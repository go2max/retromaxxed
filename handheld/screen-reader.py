# Reads one picture of the handheld's screen from the display driver (DRM/KMS). Issue #358.
# Runs as root on the handheld, sent over the app's SSH link on standard input: sudo -n python3 -I -
# Standard library only. Changes nothing: no mode set, no DRM master, no writes to the card.
# Output: one JSON line (the header), then the raw frame bytes. On a refusal: one JSON line with "ok": false, exit 2.
# Struct sizes and ioctl numbers come from the kernel's uapi headers (drm.h, drm_mode.h). Kernel 4.4 has no GETFB2:
# the reader then falls back to GETFB and says so in the header.
import ctypes
import fcntl
import json
import mmap
import os
import signal
import struct
import sys

DEVICE = '/dev/dri/card0'
TIME_LIMIT_S = 5
MAX_FRAME_BYTES = 8400000
ERRNO_NO_IOCTL = (25, 22, 2)  # ENOTTY, EINVAL, ENOENT: the kernel has no such ioctl

_WRITE, _READ = 1, 2


def _ioc(direction, nr, size):
    return (direction << 30) | (size << 16) | (ord('d') << 8) | nr


CAP = struct.Struct('<QQ')            # drm_set_client_cap, 16 bytes
RES = struct.Struct('<4Q8I')          # drm_mode_card_res, 64 bytes
CRTC = struct.Struct('<QIIIIIII68s')  # drm_mode_crtc with its modeinfo, 104 bytes
PLANE_RES = struct.Struct('<QI4x')    # drm_mode_get_plane_res, 16 bytes
PLANE = struct.Struct('<6IQ')         # drm_mode_get_plane, 32 bytes
FB = struct.Struct('<7I')             # drm_mode_fb_cmd, 28 bytes
FB2 = struct.Struct('<5I4I4I4I4x4Q')  # drm_mode_fb_cmd2, 104 bytes
OBJ_PROPS = struct.Struct('<QQIII4x')  # drm_mode_obj_get_properties, 32 bytes (count_props, obj_id, obj_type, pad)
PROP = struct.Struct('<QQII32sII')    # drm_mode_get_property, 64 bytes
PRIME = struct.Struct('<IIi')         # drm_prime_handle, 12 bytes
GEM_CLOSE = struct.Struct('<II')      # drm_gem_close, 8 bytes
MAP_DUMB = struct.Struct('<IIQ')      # drm_mode_map_dumb, 16 bytes

SET_CLIENT_CAP = _ioc(_WRITE, 0x0d, CAP.size)
GET_RESOURCES = _ioc(_READ | _WRITE, 0xa0, RES.size)
GET_CRTC = _ioc(_READ | _WRITE, 0xa1, CRTC.size)
GET_PLANE_RES = _ioc(_READ | _WRITE, 0xb5, PLANE_RES.size)
GET_PLANE = _ioc(_READ | _WRITE, 0xb6, PLANE.size)
GET_FB = _ioc(_READ | _WRITE, 0xad, FB.size)
GET_FB2 = _ioc(_READ | _WRITE, 0xce, FB2.size)
OBJ_GET_PROPERTIES = _ioc(_READ | _WRITE, 0xb9, OBJ_PROPS.size)
GET_PROPERTY = _ioc(_READ | _WRITE, 0xaa, PROP.size)
PRIME_HANDLE_TO_FD = _ioc(_READ | _WRITE, 0x2d, PRIME.size)
GEM_CLOSE_REQ = _ioc(_WRITE, 0x09, GEM_CLOSE.size)
MAP_DUMB_REQ = _ioc(_READ | _WRITE, 0xb3, MAP_DUMB.size)

CAP_UNIVERSAL_PLANES = 2
CAP_ATOMIC = 3
OBJECT_CRTC = 0xcccccccc
OBJECT_PLANE = 0xeeeeeeee
FORMATS = {
    int.from_bytes(b'XR24', 'little'): ('xrgb8888', 4),
    int.from_bytes(b'RG16', 'little'): ('rgb565', 2),
}
LINEAR = 0
ROTATIONS = {1: 0, 2: 90, 4: 180, 8: 270}
REFLECT_BITS = 16 | 32


class Refused(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


class Card:
    """The real device. Opening it does not make this process the DRM master."""

    def __init__(self, path=DEVICE):
        self.fd = os.open(path, os.O_RDWR | os.O_CLOEXEC)

    def ioctl(self, request, buf):
        fcntl.ioctl(self.fd, request, buf, True)

    def prime_fd(self, handle):
        buf = bytearray(PRIME.pack(handle, 0, -1))
        self.ioctl(PRIME_HANDLE_TO_FD, buf)
        return PRIME.unpack(bytes(buf))[2]

    def map_dumb(self, handle, length):
        buf = bytearray(MAP_DUMB.pack(handle, 0, 0))
        self.ioctl(MAP_DUMB_REQ, buf)
        offset = MAP_DUMB.unpack(bytes(buf))[2]
        return mmap.mmap(self.fd, length, mmap.MAP_SHARED, mmap.PROT_READ, offset=offset)

    def close_handle(self, handle):
        self.ioctl(GEM_CLOSE_REQ, bytearray(GEM_CLOSE.pack(handle, 0)))

    def close(self):
        os.close(self.fd)


def _address(array):
    return ctypes.addressof(array) if array is not None and len(array) > 0 else 0


def _resources(card):
    """Counts first (no arrays), then the CRTC ids."""
    buf = bytearray(RES.size)
    card.ioctl(GET_RESOURCES, buf)
    counts = RES.unpack(bytes(buf))
    crtc_count = counts[5]
    crtcs = (ctypes.c_uint32 * crtc_count)()
    buf = bytearray(RES.pack(0, _address(crtcs), 0, 0, 0, crtc_count, 0, 0, 0, 0, 0, 0))
    card.ioctl(GET_RESOURCES, buf)
    return list(crtcs)


def _plane_ids(card):
    buf = bytearray(PLANE_RES.size)
    card.ioctl(GET_PLANE_RES, buf)
    count = PLANE_RES.unpack(bytes(buf))[1]
    ids = (ctypes.c_uint32 * count)()
    buf = bytearray(PLANE_RES.pack(_address(ids), count))
    card.ioctl(GET_PLANE_RES, buf)
    return list(ids)


def _property_names(card, prop_ids):
    names = {}
    for pid in prop_ids:
        buf = bytearray(PROP.pack(0, 0, pid, 0, b'', 0, 0))
        card.ioctl(GET_PROPERTY, buf)
        raw = PROP.unpack(bytes(buf))[4]
        names[pid] = raw.split(b'\0', 1)[0].decode('ascii', 'replace')
    return names


def _object_props(card, obj_id, obj_type):
    """Property name to value for one object. Values of signed properties come back as unsigned 64-bit numbers."""
    buf = bytearray(OBJ_PROPS.pack(0, 0, 0, obj_id, obj_type))
    card.ioctl(OBJ_GET_PROPERTIES, buf)
    count = OBJ_PROPS.unpack(bytes(buf))[2]
    ids = (ctypes.c_uint32 * count)()
    values = (ctypes.c_uint64 * count)()
    buf = bytearray(OBJ_PROPS.pack(_address(ids), _address(values), count, obj_id, obj_type))
    card.ioctl(OBJ_GET_PROPERTIES, buf)
    names = _property_names(card, list(ids))
    return {names.get(pid, ''): value for pid, value in zip(ids, values)}


def _signed(value):
    return value - (1 << 64) if value >= (1 << 63) else value


def _crtc_size(card, crtc_id):
    buf = bytearray(CRTC.pack(0, 0, crtc_id, 0, 0, 0, 0, 0, b'\0' * 68))
    card.ioctl(GET_CRTC, buf)
    fields = CRTC.unpack(bytes(buf))
    mode = fields[8]
    width, height = struct.unpack_from('<H', mode, 4)[0], struct.unpack_from('<H', mode, 14)[0]
    return fields[7], width, height


def _visible_planes(card, crtc_id):
    """Every plane on this CRTC that has a framebuffer, with its position, size and layer order."""
    found = []
    for index, plane_id in enumerate(_plane_ids(card)):
        buf = bytearray(PLANE.pack(plane_id, 0, 0, 0, 0, 0, 0))
        card.ioctl(GET_PLANE, buf)
        _, plane_crtc, fb_id = PLANE.unpack(bytes(buf))[:3]
        if plane_crtc != crtc_id or fb_id == 0:
            continue
        props = _object_props(card, plane_id, OBJECT_PLANE)
        rotation = props.get('rotation', 1)
        found.append({
            'id': plane_id,
            'index': index,
            'fb': fb_id,
            'x': _signed(props.get('CRTC_X', 0)),
            'y': _signed(props.get('CRTC_Y', 0)),
            'w': props.get('CRTC_W', 0),
            'h': props.get('CRTC_H', 0),
            'zpos': props.get('zpos', index),
            'rotation': rotation,
        })
    return found


def _framebuffer(card, fb_id, notes):
    """Size, pitch, format, layout and the buffer handle of one framebuffer. Refuses what it cannot read."""
    try:
        buf = bytearray(FB2.size)
        struct.pack_into('<I', buf, 0, fb_id)
        card.ioctl(GET_FB2, buf)
        f = FB2.unpack(bytes(buf))
        width, height, pixel_format, flags = f[1], f[2], f[3], f[4]
        handle, pitch, offset = f[5], f[9], f[13]
        modifier = f[17] if flags & 2 else LINEAR
        legacy = False
    except OSError as error:
        if error.errno not in ERRNO_NO_IOCTL:
            raise
        buf = bytearray(FB.size)
        struct.pack_into('<I', buf, 0, fb_id)
        card.ioctl(GET_FB, buf)
        _, width, height, pitch, bpp, depth, handle = FB.unpack(bytes(buf))
        pixel_format = {(32, 24): int.from_bytes(b'XR24', 'little'), (16, 16): int.from_bytes(b'RG16', 'little')}.get((bpp, depth), 0)
        modifier, offset, legacy = LINEAR, 0, True
        notes.append('This kernel has no GETFB2, so the layout was read with GETFB and is taken as linear.')
    if handle == 0:
        raise Refused('no-handle')
    if modifier != LINEAR:
        _drop(card, handle)
        raise Refused('modifier')
    if pixel_format not in FORMATS:
        _drop(card, handle)
        raise Refused('format')
    name, bytes_per_pixel = FORMATS[pixel_format]
    if pitch < width * bytes_per_pixel or width < 1 or height < 1:
        _drop(card, handle)
        raise Refused('size')
    if pitch * height > MAX_FRAME_BYTES:
        _drop(card, handle)
        raise Refused('too-big')
    return {'width': width, 'height': height, 'format': name, 'pitch': pitch, 'offset': offset, 'handle': handle, 'legacy': legacy}


def _drop(card, handle):
    """Closes a buffer handle this reader was given. Never raises: a handle that will not close ends with the reader."""
    try:
        card.close_handle(handle)
    except OSError:
        pass


def _copy_frame(card, fb):
    length = fb['offset'] + fb['pitch'] * fb['height']
    try:
        fd = card.prime_fd(fb['handle'])
        try:
            view = mmap.mmap(fd, length, mmap.MAP_SHARED, mmap.PROT_READ)
        finally:
            os.close(fd)
    except OSError:
        view = card.map_dumb(fb['handle'], length)
    try:
        start = fb['offset']
        return bytes(view[start:start + fb['pitch'] * fb['height']])
    finally:
        view.close()


def read_picture(card):
    """Returns (header, frame bytes) for the screen, or raises Refused with a short code. Changes nothing on the card."""
    notes = []
    for cap in (CAP_UNIVERSAL_PLANES, CAP_ATOMIC):
        try:
            card.ioctl(SET_CLIENT_CAP, bytearray(CAP.pack(cap, 1)))
        except OSError:
            raise Refused('no-kms')
    chosen = None
    for crtc_id in _resources(card):
        active, width, height = _crtc_size(card, crtc_id)
        if not active or width < 1 or height < 1:
            continue
        visible = _visible_planes(card, crtc_id)
        covering = [p for p in visible if p['x'] == 0 and p['y'] == 0 and p['w'] >= width and p['h'] >= height]
        if covering:
            top = max(covering, key=lambda p: (p['zpos'], p['index']))
            chosen = (crtc_id, width, height, top, len(visible))
            break
    if chosen is None:
        raise Refused('no-plane')
    crtc_id, screen_w, screen_h, top, count = chosen
    bits = [bit for bit in ROTATIONS if top['rotation'] & bit]
    if top['rotation'] & REFLECT_BITS:
        raise Refused('reflect')
    if len(bits) > 1:
        raise Refused('rotation')
    turn = ROTATIONS[bits[0]] if bits else 0
    if count > 1:
        notes.append('Several planes are on the screen. The picture is the topmost one that covers it, so parts drawn by the others may be missing.')
    fb = _framebuffer(card, top['fb'], notes)
    try:
        frame = _copy_frame(card, fb)
    finally:
        _drop(card, fb['handle'])
    header = {
        'ok': True,
        'width': fb['width'],
        'height': fb['height'],
        'format': fb['format'],
        'stride': fb['pitch'],
        'turn': turn,
        'screen': [screen_w, screen_h],
        'crtc': crtc_id,
        'plane': top['id'],
        'blended': count > 1,
        'notes': notes,
    }
    return header, frame


def _fail(code):
    sys.stdout.buffer.write((json.dumps({'ok': False, 'reason': code}) + '\n').encode('ascii'))
    sys.stdout.buffer.flush()
    return 2


class _Late(Exception):
    pass


def _late(signum, frame):
    raise _Late()


def main():
    signal.signal(signal.SIGALRM, _late)
    signal.alarm(TIME_LIMIT_S)
    try:
        card = Card()
    except OSError:
        signal.alarm(0)
        return _fail('no-drm')
    try:
        header, frame = read_picture(card)
        signal.alarm(0)
    except Refused as refusal:
        signal.alarm(0)
        return _fail(refusal.code)
    except _Late:
        return _fail('timeout')
    except OSError:
        signal.alarm(0)
        return _fail('read-failed')
    finally:
        signal.alarm(0)
        card.close()
    sys.stdout.buffer.write((json.dumps(header) + '\n').encode('utf-8'))
    sys.stdout.buffer.write(frame)
    sys.stdout.buffer.flush()
    return 0


if __name__ == '__main__':
    sys.exit(main())
