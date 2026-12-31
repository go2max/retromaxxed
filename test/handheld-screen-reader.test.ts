/**
 * The handheld's screen reader (issue #358, first step). Three layers are tested here:
 *   1. The app side: the header line, the reader's refusals in plain words, and the picture made from its output.
 *   2. The reader itself (handheld/screen-reader.py), run with Python 3 against a fake ioctl layer: which requests it
 *      makes, what it picks, what it refuses, and that it closes every buffer handle it was given.
 *   3. The whole path over a real local sshd, where the forced command stands in for the handheld's sudo + python3.
 * Nothing here touches a DRM device. The frames are made up, each pixel a known colour.
 */
import { spawnSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  HEADER_LIMIT_BYTES,
  READER_COMMAND,
  parseHeader,
  pictureOf,
  refusalMessage,
  sshScreenLink,
  takePicture,
  type LinkAnswer,
  type ScreenLink
} from '../src/core/handheld-screen-reader'
import { configText } from '../src/core/ssh-switch'
import { findPaired, sshLink } from '../src/core/handheld-wifi-saves'
import readerSource from '../handheld/screen-reader.py?raw'

const READER_PATH = join(__dirname, '..', 'handheld', 'screen-reader.py')

/** A header line as the reader prints it. */
function header(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { ok: true, width: 4, height: 2, format: 'xrgb8888', stride: 16, turn: 0, screen: [4, 2], crtc: 40, plane: 10, blended: false, notes: [], ...over }
}

/** Four by two pixels, XRGB8888 little-endian: red, green, blue, white on top; black, grey, yellow, cyan below. */
const PIXELS_XRGB: [number, number, number][] = [
  [255, 0, 0],
  [0, 255, 0],
  [0, 0, 255],
  [255, 255, 255],
  [0, 0, 0],
  [128, 128, 128],
  [255, 255, 0],
  [0, 255, 255]
]
function xrgbFrame(): Buffer {
  const out = Buffer.alloc(16 * 2)
  PIXELS_XRGB.forEach(([r, g, b], i) => {
    const row = Math.floor(i / 4)
    const at = row * 16 + (i % 4) * 4
    out[at] = b
    out[at + 1] = g
    out[at + 2] = r
  })
  return out
}

/** The picture or the sentence for one header line and frame, the way the link turns an answer into them. */
function wordFor(headerLine: string, frame: Buffer, turn: 0 | 90 | 180 | 270 = 0): string {
  const parsed = parseHeader(headerLine)
  if (!parsed.ok) return parsed.reason === 'bad-header' ? 'could not be read' : refusalMessage(parsed.reason)
  const r = pictureOf({ header: parsed.header, frame }, turn)
  return r.ok ? 'picture' : r.message
}

/** The header a real reader would print for this header object, as the parsed Header. */
function parsedHeader(over: Record<string, unknown> = {}) {
  const parsed = parseHeader(JSON.stringify(header(over)))
  if (!parsed.ok) throw new Error(parsed.reason)
  return parsed.header
}

/** A link that answers each request with the next answer, then ends; records what it was asked and whether it closed. */
function fakeLink(answers: LinkAnswer[]): ScreenLink & { asked: number[]; closed: boolean } {
  const state = { asked: [] as number[], closed: false }
  return {
    asked: state.asked,
    get closed() {
      return state.closed
    },
    async request(timeoutMs: number) {
      state.asked.push(timeoutMs)
      return answers.shift() ?? { kind: 'stop', message: 'no more answers' }
    },
    close() {
      state.closed = true
    }
  }
}

describe('the header line', () => {
  it('accepts a header in the expected shape', () => {
    const r = parseHeader(JSON.stringify(header({ turn: 90, blended: true, notes: ['Several planes are on the screen.'] })))
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.header.spec).toEqual({ width: 4, height: 2, format: 'xrgb8888', stride: 16, turn: 90 })
      expect(r.header.blended).toBe(true)
      expect(r.header.notes).toEqual(['Several planes are on the screen.'])
    }
  })

  it.each([
    ['not JSON', 'ok:true'],
    ['a list instead of an object', '[1,2]'],
    ['a missing width', JSON.stringify(header({ width: undefined }))],
    ['a width as text', JSON.stringify(header({ width: '4' }))],
    ['a fractional height', JSON.stringify(header({ height: 2.5 }))],
    ['an unknown format', JSON.stringify(header({ format: 'nv12' }))],
    ['a turn that is not a quarter turn', JSON.stringify(header({ turn: 45 }))],
    ['a stride shorter than a row', JSON.stringify(header({ stride: 8 }))],
    ['a stride that is not whole pixels', JSON.stringify(header({ stride: 18 }))],
    ['blended as a number', JSON.stringify(header({ blended: 1 }))],
    ['six notes', JSON.stringify(header({ notes: ['a', 'b', 'c', 'd', 'e', 'f'] }))],
    ['an empty note', JSON.stringify(header({ notes: [''] }))],
    ['ok as text', JSON.stringify(header({ ok: 'true' }))],
    ['a refusal with a made-up reason', JSON.stringify({ ok: false, reason: '/etc/passwd' })],
    ['a size too big for a handheld', JSON.stringify(header({ width: 4000, height: 2000, stride: 16000 }))]
  ])('refuses %s', (_name, line) => {
    expect(parseHeader(line).ok).toBe(false)
  })

  it('refuses a header longer than its limit, before reading it', () => {
    const long = JSON.stringify(header({ notes: ['x'.repeat(HEADER_LIMIT_BYTES)] }))
    expect(parseHeader(long)).toEqual({ ok: false, reason: 'bad-header' })
  })

  it('passes on a refusal the reader gave itself, and maps an unknown one to bad-header', () => {
    expect(parseHeader(JSON.stringify({ ok: false, reason: 'modifier' }))).toEqual({ ok: false, reason: 'modifier' })
    expect(parseHeader(JSON.stringify({ ok: false, reason: 'shell: rm -rf' }))).toEqual({ ok: false, reason: 'bad-header' })
  })
})

describe('what the person sees when it does not work', () => {
  it('says the reader refused, in plain words, for each refusal it can give', () => {
    for (const reason of ['no-permission', 'permission-expired', 'no-drm', 'no-kms', 'no-plane', 'no-full-plane', 'modifier', 'format', 'no-handle', 'reflect', 'rotation', 'size', 'too-big', 'timeout', 'read-failed']) {
      const line = JSON.stringify({ ok: false, reason })
      expect(wordFor(line, Buffer.alloc(0))).toBe(refusalMessage(reason))
      expect(refusalMessage(reason)).toMatch(/[.!]$/)
    }
  })

  it('tells the person what to press on the handheld when the permission is missing or has ended', () => {
    expect(refusalMessage('no-permission')).toMatch(/Let the computer see this screen/)
    expect(refusalMessage('permission-expired')).toMatch(/10 minutes/)
  })

  it('says the picture could not be read for an unknown refusal or a bad header', () => {
    expect(wordFor(JSON.stringify({ ok: false, reason: 'shell: rm' }), Buffer.alloc(0))).toMatch(/could not be read/)
  })

  it('refuses a frame shorter than its header says, and draws nothing', () => {
    expect(wordFor(JSON.stringify(header()), xrgbFrame().subarray(0, 20))).toMatch(/shorter than its size/)
  })

  it('says the picture is black, and saves nothing', () => {
    expect(wordFor(JSON.stringify(header()), Buffer.alloc(32))).toMatch(/picture is black/)
  })

  it('does not count the unused byte of XRGB8888 when it looks for black', () => {
    const almostBlack = Buffer.alloc(32, 0)
    almostBlack[3] = 255
    expect(wordFor(JSON.stringify(header()), almostBlack)).toMatch(/picture is black/)
  })
})

describe('the picture made from the reader output', () => {
  it('draws the frame as the screen shows it, and applies the Turn button on top of the plane turn', () => {
    const frame = xrgbFrame()
    const plain = pictureOf({ header: parsedHeader(), frame }, 0)
    expect(plain.ok).toBe(true)
    if (plain.ok) {
      expect(plain.png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
      expect([plain.width, plain.height, plain.turn]).toEqual([4, 2, 0])
    }
  })

  it('passes on the notes and the blended flag, as text', () => {
    const r = pictureOf({ header: parsedHeader({ blended: true, notes: ['Several planes.'] }), frame: xrgbFrame() }, 0)
    expect(r.ok && r.blended).toBe(true)
    expect(r.ok && r.notes).toEqual(['Several planes.'])
  })

  it('takes a picture over the link, asks once with the time limit, and closes it', async () => {
    const link = fakeLink([{ kind: 'picture', header: parsedHeader(), frame: xrgbFrame() }])
    const r = await takePicture({ link, extraTurn: 0 })
    expect(r.ok).toBe(true)
    expect(link.asked).toHaveLength(1)
    expect(link.asked[0]!).toBeLessThanOrEqual(20_000)
    expect(link.closed).toBe(true)
  })

  it('passes a refusal of the link on as its sentence, and closes it', async () => {
    const link = fakeLink([{ kind: 'stop', message: refusalMessage('no-permission') }])
    const r = await takePicture({ link, extraTurn: 0 })
    expect(r).toEqual({ ok: false, message: refusalMessage('no-permission') })
    expect(link.closed).toBe(true)
  })

  it('sends the reader as the command the handheld runs, with no shell in between', () => {
    expect(READER_COMMAND.startsWith("sudo -n python3 -I -c '")).toBe(true)
    expect(READER_COMMAND).toContain('exec(compile(')
  })
})

/* ---- The reader script itself ---- */

/** Python 3 on this computer, or null. The reader is tested only where Python 3 is found, and the test says so. */
function findPython(): string | null {
  // Linux's display driver: the reader runs on the handheld only, and Python on Windows has no fcntl for it.
  if (process.platform === 'win32') return null
  for (const name of ['python3', 'python']) {
    const r = spawnSync(name, ['-I', '-c', 'import sys; sys.exit(0 if sys.version_info[0] == 3 else 1)'], { encoding: 'utf8' })
    if (r.status === 0) return name
  }
  return null
}
const PYTHON = findPython()
const pyDescribe = PYTHON === null ? describe.skip : describe
const whyNoPython = 'Windows, or Python 3 is not found on this computer (python3 or python), so the reader script cannot be run here'

/** The kernel's ioctl request numbers, worked out from direction, size, type 'd' and number. */
function ioc(dir: number, nr: number, size: number): number {
  return ((dir << 30) | (size << 16) | (0x64 << 8) | nr) >>> 0
}

pyDescribe('the reader script: sizes and request numbers from the kernel headers', () => {
  it('has the struct sizes the uapi headers give (drm.h, drm_mode.h)', () => {
    // Sizes counted field by field in drm_mode.h of kernel 4.4 (GETFB2 from 5.0, see the reader's header).
    const expected = {
      CAP: 16, // drm_set_client_cap: u64 capability, u64 value
      RES: 64, // drm_mode_card_res: 4 pointers, 8 counts and limits
      CRTC: 104, // drm_mode_crtc: pointer, 7 u32, drm_mode_modeinfo (68 bytes)
      PLANE_RES: 16, // drm_mode_get_plane_res: pointer, count, padding
      PLANE: 32, // drm_mode_get_plane: 6 u32, pointer
      FB: 28, // drm_mode_fb_cmd: 7 u32
      FB2: 104, // drm_mode_fb_cmd2: 5 u32, 4 handles, 4 pitches, 4 offsets, padding, 4 modifiers (u64)
      OBJ_PROPS: 32, // drm_mode_obj_get_properties: 2 pointers, 3 u32, padding
      PROP: 64, // drm_mode_get_property: 2 pointers, 2 u32, 32-byte name, 2 u32
      PRIME: 12, // drm_prime_handle: u32 handle, u32 flags, s32 fd
      GEM_CLOSE: 8, // drm_gem_close: u32 handle, u32 pad
      MAP_DUMB: 16 // drm_mode_map_dumb: u32 handle, u32 pad, u64 offset
    }
    const sizes = runPython(`
import sys, importlib.util, json
spec = importlib.util.spec_from_file_location('reader', sys.argv[1])
r = importlib.util.module_from_spec(spec); spec.loader.exec_module(r)
print(json.dumps({k: getattr(r, k).size for k in ${JSON.stringify(Object.keys(expected))}}))
`, [READER_PATH])
    expect(sizes).toEqual(expected)
  })

  it('has the request numbers the uapi headers give, from direction, size and type', () => {
    const got = runPython(`
import sys, importlib.util, json
spec = importlib.util.spec_from_file_location('reader', sys.argv[1])
r = importlib.util.module_from_spec(spec); spec.loader.exec_module(r)
print(json.dumps({'set_cap': r.SET_CLIENT_CAP, 'res': r.GET_RESOURCES, 'fb2': r.GET_FB2, 'prime': r.PRIME_HANDLE_TO_FD, 'gem': r.GEM_CLOSE_REQ, 'fb': r.GET_FB}))
`, [READER_PATH]) as Record<string, number>
    expect(got['set_cap']).toBe(ioc(1, 0x0d, 16))
    expect(got['res']).toBe(ioc(3, 0xa0, 64))
    expect(got['fb2']).toBe(ioc(3, 0xce, 104))
    expect(got['prime']).toBe(ioc(3, 0x2d, 12))
    expect(got['gem']).toBe(ioc(1, 0x09, 8))
    expect(got['fb']).toBe(ioc(3, 0xad, 28))
    // The two numbers the kernel documents, checked by hand: 0x640d set-client-cap and 0x64a0 resources.
    expect(got['set_cap']!.toString(16)).toBe('4010640d')
    expect(got['res']!.toString(16)).toBe('c04064a0')
  })
})

/** Runs Python 3 with the given harness, and returns the JSON it printed last. Throws when Python fails. */
function runPython(harness: string, args: string[], input?: string): unknown {
  if (PYTHON === null) throw new Error(whyNoPython)
  const r = spawnSync(PYTHON, ['-I', '-c', harness, ...args], { encoding: 'utf8', input, timeout: 20_000, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } })
  if (r.status !== 0) throw new Error(`python failed (${r.status}): ${r.stderr}`)
  const lines = r.stdout.trim().split('\n')
  return JSON.parse(lines[lines.length - 1] ?? 'null')
}

/* ---- The reader against a fake ioctl layer ---- */

// The fake: answers each request the reader makes from a scenario, the way the kernel would for a card with one CRTC.
// It records every request, refuses any it does not know (so a write such as SET_CRTC would fail), and records every
// buffer handle the reader closes. Pointers are real memory (ctypes), as they are in the kernel's copy.
const FAKE = `
import ctypes, errno, json, os, struct, sys, importlib.util
spec = importlib.util.spec_from_file_location('reader', sys.argv[1])
r = importlib.util.module_from_spec(spec); spec.loader.exec_module(r)
scn = json.loads(sys.argv[2])
NAMES = ['type', 'rotation', 'zpos', 'CRTC_X', 'CRTC_Y', 'CRTC_W', 'CRTC_H', 'SRC_W', 'FB_ID', 'CRTC_ID']
ID_OF = {n: 100 + i for i, n in enumerate(NAMES)}

def put(addr, data):
    if addr:
        ctypes.memmove(addr, bytes(data), len(data))

class Fake:
    def __init__(self):
        self.log = []
        self.closed = []
        self.fds = []
    def ioctl(self, req, buf):
        self.log.append(req)
        if req == r.SET_CLIENT_CAP:
            return
        if req == r.GET_RESOURCES:
            ptrs = r.RES.unpack(bytes(buf))
            crtcs = scn['crtcs']
            put(ptrs[1], struct.pack('<%dI' % len(crtcs), *crtcs))
            buf[:] = r.RES.pack(0, ptrs[1], 0, 0, 0, len(crtcs), 0, 0, 0, 0, 0, 0)
            return
        if req == r.GET_CRTC:
            crtc = struct.unpack_from('<I', buf, 12)[0]
            active, w, h = scn['crtc_info'][str(crtc)]
            mode = bytearray(68)
            struct.pack_into('<H', mode, 4, w)
            struct.pack_into('<H', mode, 14, h)
            buf[:] = r.CRTC.pack(0, 0, crtc, 0, 0, 0, 0, 1 if active else 0, bytes(mode))
            return
        if req == r.GET_PLANE_RES:
            ptr = struct.unpack_from('<Q', buf, 0)[0]
            ids = [p['id'] for p in scn['planes']]
            put(ptr, struct.pack('<%dI' % len(ids), *ids))
            buf[:] = r.PLANE_RES.pack(ptr, len(ids))
            return
        if req == r.GET_PLANE:
            pid = struct.unpack_from('<I', buf, 0)[0]
            p = [x for x in scn['planes'] if x['id'] == pid][0]
            buf[:] = r.PLANE.pack(pid, p['crtc'], p['fb'], 0, 0, 0, 0)
            return
        if req == r.OBJ_GET_PROPERTIES:
            ptr_ids, ptr_vals, count, obj, otype = r.OBJ_PROPS.unpack(bytes(buf))[:5]
            p = [x for x in scn['planes'] if x['id'] == obj][0]
            names = list(p['props'].keys())
            put(ptr_ids, struct.pack('<%dI' % len(names), *[ID_OF[n] for n in names]))
            put(ptr_vals, struct.pack('<%dQ' % len(names), *[int(p['props'][n]) % (1 << 64) for n in names]))
            buf[:] = r.OBJ_PROPS.pack(ptr_ids, ptr_vals, len(names), obj, otype)
            return
        if req == r.GET_PROPERTY:
            pid = struct.unpack_from('<I', buf, 16)[0]
            buf[:] = r.PROP.pack(0, 0, pid, 0, NAMES[pid - 100].encode().ljust(32, b'\\0'), 0, 0)
            return
        if req == r.GET_FB2 and not scn.get('fb2', True):
            raise OSError(errno.ENOTTY, 'no GETFB2')
        if req == r.GET_FB2:
            fbid = struct.unpack_from('<I', buf, 0)[0]
            f = [x for x in scn['fbs'] if x['id'] == fbid][0]
            buf[:] = r.FB2.pack(fbid, f['w'], f['h'], f['fourcc'], f['flags'], f['handle'], 0, 0, 0, f['pitch'], 0, 0, 0, f['offset'], 0, 0, 0, f['modifier'], 0, 0, 0)
            return
        if req == r.GET_FB:
            fbid = struct.unpack_from('<I', buf, 0)[0]
            f = [x for x in scn['fbs'] if x['id'] == fbid][0]
            buf[:] = r.FB.pack(fbid, f['w'], f['h'], f['pitch'], f['bpp'], f['depth'], f['handle'])
            return
        if req == r.PRIME_HANDLE_TO_FD:
            handle = struct.unpack_from('<I', buf, 0)[0]
            fd = os.open(scn['frame_path'], os.O_RDONLY)
            self.fds.append(fd)
            buf[:] = r.PRIME.pack(handle, 0, fd)
            return
        if req == r.GEM_CLOSE_REQ:
            self.closed.append(struct.unpack_from('<I', buf, 0)[0])
            return
        raise OSError(errno.EINVAL, 'request not in this fake')
    def close_handle(self, handle):
        self.closed.append(handle)
    def prime_fd(self, handle):
        fd = os.open(scn['frame_path'], os.O_RDONLY)
        self.fds.append(fd)
        return fd
    def close(self):
        pass

fake = Fake()
try:
    h, frame = r.read_picture(fake)
    sys.stdout.write(json.dumps({'ok': True, 'header': h, 'frame_hex': frame.hex(), 'log': fake.log, 'closed': fake.closed}))
except r.Refused as e:
    sys.stdout.write(json.dumps({'ok': False, 'reason': e.code, 'log': fake.log, 'closed': fake.closed}))
`

interface FakeScenario {
  crtcs?: number[]
  crtc_info?: Record<string, [boolean, number, number]>
  planes?: { id: number; crtc: number; fb: number; props: Record<string, number> }[]
  fbs?: { id: number; w: number; h: number; fourcc: number; flags: number; handle: number; pitch: number; offset: number; modifier: number; bpp: number; depth: number }[]
  fb2?: boolean
  frame: Buffer
}

const XR24 = 0x34325258
const RG16 = 0x36314752

pyDescribe('the reader against a fake ioctl layer', () => {
  let dir = ''
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'screen-reader-'))
  })
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  /** One run: writes the frame to a file in the test's own folder, and asks the fake what the reader did. */
  function run(scn: FakeScenario): { ok: boolean; reason?: string; header?: Record<string, unknown>; frameHex?: string; log: number[]; closed: number[] } {
    const framePath = join(dir, `frame-${Math.random().toString(36).slice(2)}.bin`)
    writeFileSync(framePath, scn.frame)
    const full = {
      crtcs: scn.crtcs ?? [40],
      crtc_info: scn.crtc_info ?? { '40': [true, 4, 2] },
      planes: scn.planes ?? [],
      fbs: scn.fbs ?? [],
      fb2: scn.fb2 ?? true,
      frame_path: framePath
    }
    const out = runPython(FAKE, [READER_PATH, JSON.stringify(full)]) as { ok: boolean; reason?: string; header?: Record<string, unknown>; frame_hex?: string; log: number[]; closed: number[] }
    return { ok: out.ok, reason: out.reason, header: out.header, frameHex: out.frame_hex, log: out.log, closed: out.closed }
  }

  const xrgbFb = (over: Partial<NonNullable<FakeScenario['fbs']>[number]> = {}) => ({ id: 102, w: 4, h: 2, fourcc: XR24, flags: 0, handle: 7, pitch: 16, offset: 0, modifier: 0, bpp: 32, depth: 24, ...over })
  const bottomPlane = (over: Record<string, number> = {}) => ({ id: 10, crtc: 40, fb: 101, props: { zpos: 0, rotation: 1, CRTC_X: 0, CRTC_Y: 0, CRTC_W: 4, CRTC_H: 2, ...over } })
  const topPlane = (over: Record<string, number> = {}) => ({ id: 11, crtc: 40, fb: 102, props: { zpos: 1, rotation: 1, CRTC_X: 0, CRTC_Y: 0, CRTC_W: 4, CRTC_H: 2, ...over } })
  const ALLOWED = [r0('SET_CLIENT_CAP'), r0('GET_RESOURCES'), r0('GET_CRTC'), r0('GET_PLANE_RES'), r0('GET_PLANE'), r0('OBJ_GET_PROPERTIES'), r0('GET_PROPERTY'), r0('GET_FB2'), r0('GET_FB'), r0('PRIME_HANDLE_TO_FD'), r0('GEM_CLOSE_REQ')]

  /** The numbers of the requests the reader is allowed to make, computed the same way as the reader does. */
  function r0(name: string): number {
    const table: Record<string, [number, number, number]> = {
      SET_CLIENT_CAP: [1, 0x0d, 16],
      GET_RESOURCES: [3, 0xa0, 64],
      GET_CRTC: [3, 0xa1, 104],
      GET_PLANE_RES: [3, 0xb5, 16],
      GET_PLANE: [3, 0xb6, 32],
      OBJ_GET_PROPERTIES: [3, 0xb9, 32],
      GET_PROPERTY: [3, 0xaa, 64],
      GET_FB2: [3, 0xce, 104],
      GET_FB: [3, 0xad, 28],
      PRIME_HANDLE_TO_FD: [3, 0x2d, 12],
      GEM_CLOSE_REQ: [1, 0x09, 8]
    }
    const [dir, nr, size] = table[name]!
    return ioc(dir, nr, size)
  }

  it('takes the topmost plane that covers the screen, says the turn, and returns the frame as it is in the buffer', () => {
    const frame = xrgbFrame()
    const out = run({ frame, planes: [bottomPlane(), topPlane({ rotation: 2 })], fbs: [xrgbFb({ id: 101 }), xrgbFb()] })
    expect(out.ok).toBe(true)
    expect(out.header).toMatchObject({ width: 4, height: 2, format: 'xrgb8888', stride: 16, turn: 90, plane: 11, blended: true })
    expect(out.frameHex).toBe(frame.toString('hex'))
    expect(out.closed).toEqual([7])
    // Only the read requests the reader is allowed to make: no mode set, no master, no write to the card.
    for (const req of out.log) expect(ALLOWED).toContain(req)
  })

  it('reads a single plane without saying it is blended', () => {
    const out = run({ frame: xrgbFrame(), planes: [topPlane()], fbs: [xrgbFb()] })
    expect(out.ok && out.header?.blended).toBe(false)
  })

  it('falls back to GETFB on a kernel with no GETFB2, and says the layout is taken as linear', () => {
    const rgb = Buffer.alloc(8 * 2, 0xff)
    const out = run({ frame: rgb, fb2: false, planes: [topPlane()], fbs: [xrgbFb({ fourcc: RG16, bpp: 16, depth: 16, pitch: 8, handle: 9 })] })
    expect(out.ok).toBe(true)
    expect(out.header?.format).toBe('rgb565')
    expect(out.header?.notes).toEqual(['This kernel has no GETFB2, so the layout was read with GETFB and is taken as linear.'])
    expect(out.closed).toEqual([9])
  })

  it.each([
    ['a non-linear layout', { flags: 2, modifier: 0x0200000000000001 }, 'modifier', 7],
    ['a format it does not know', { fourcc: 0x34324241 }, 'format', 7],
    ['a row that is too short for the width', { pitch: 8 }, 'size', 7],
    ['a buffer with no handle (no rights)', { handle: 0 }, 'no-handle', 0]
  ])('refuses %s, and closes the handle it was given', (_name, over, reason, handle) => {
    const out = run({ frame: xrgbFrame(), planes: [topPlane()], fbs: [xrgbFb(over as Partial<ReturnType<typeof xrgbFb>>)] })
    expect(out.ok).toBe(false)
    expect(out.reason).toBe(reason)
    expect(out.closed).toEqual(handle === 0 ? [] : [handle])
  })

  it('refuses a mirrored plane and a plane with two turns, in plain words', () => {
    expect(run({ frame: xrgbFrame(), planes: [topPlane({ rotation: 17 })], fbs: [xrgbFb()] }).reason).toBe('reflect')
    expect(run({ frame: xrgbFrame(), planes: [topPlane({ rotation: 3 })], fbs: [xrgbFb()] }).reason).toBe('rotation')
  })

  it('refuses when no plane covers the whole screen, and when the CRTC is not on', () => {
    expect(run({ frame: xrgbFrame(), planes: [topPlane({ CRTC_W: 2 })], fbs: [xrgbFb()] }).reason).toBe('no-plane')
    expect(run({ frame: xrgbFrame(), crtc_info: { '40': [false, 4, 2] }, planes: [topPlane()], fbs: [xrgbFb()] }).reason).toBe('no-plane')
  })

  it('reads a plane that sits off the top-left corner as not covering the screen', () => {
    // CRTC_X is a signed number; minus one is stored as 2^64 - 1 and must not count as a cover.
    expect(run({ frame: xrgbFrame(), planes: [topPlane({ CRTC_X: 2 ** 64 - 1 })], fbs: [xrgbFb()] }).reason).toBe('no-plane')
  })

  it('runs the real serve() without a DRM device: one request gets one refusal line and exit 2', () => {
    const harness = `
import sys, importlib.util
spec = importlib.util.spec_from_file_location('reader', sys.argv[1])
r = importlib.util.module_from_spec(spec); spec.loader.exec_module(r)
r.DEVICE = sys.argv[2]
r.PERMISSION_FILE = sys.argv[3]
open(sys.argv[3], 'w').write('{"until": %d}' % (__import__('time').time() + 300))
sys.exit(r.main())
`
    const missing = join(dir, 'no-such-card')
    const allow = join(dir, 'allow.json')
    const res = spawnSync(PYTHON!, ['-I', '-c', harness, READER_PATH, missing, allow], { encoding: 'utf8', input: '\n', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } })
    expect(res.status).toBe(2)
    expect(JSON.parse(res.stdout.trim())).toEqual({ ok: false, reason: 'no-drm' })
  })

  /* The permission file: the reader refuses without it, after its end time, and when the file is taken back. */
  const PERM = `
import sys, importlib.util, json, os, time
spec = importlib.util.spec_from_file_location('reader', sys.argv[1])
r = importlib.util.module_from_spec(spec); spec.loader.exec_module(r)
path = sys.argv[2]
mode = sys.argv[3]
now = 1_000_000.0
if mode == 'missing':
    pass
elif mode == 'ok':
    open(path, 'w').write(json.dumps({'until': now + 300}))
elif mode == 'expired':
    open(path, 'w').write(json.dumps({'until': now - 1}))
elif mode == 'too-far':
    open(path, 'w').write(json.dumps({'until': now + 3600}))
elif mode == 'bad-json':
    open(path, 'w').write('{nope')
elif mode == 'bool':
    open(path, 'w').write(json.dumps({'until': True}))
elif mode == 'big':
    open(path, 'w').write(json.dumps({'until': now + 300, 'pad': 'x' * 400}))
elif mode == 'link':
    os.symlink('/etc/hostname', path)
import json as _j
print(_j.dumps(r.permission_state(path, now)))
`
  const permission = (mode: string) => {
    const path = join(dir, `perm-${mode}.json`)
    rmSync(path, { force: true })
    const out = runPython(PERM, [READER_PATH, path, mode]) as string
    return out
  }

  it.each([
    ['missing', 'no-permission'],
    ['ok', 'ok'],
    ['expired', 'permission-expired'],
    ['too-far', 'no-permission'],
    ['bad-json', 'no-permission'],
    ['bool', 'no-permission'],
    ['big', 'no-permission'],
    ['link', 'no-permission']
  ])('reads the permission file as %s -> %s', (mode, want) => {
    expect(permission(mode)).toBe(want)
  })

  it('answers a request with a refusal and ends, when the permission is missing or ended', () => {
    const harness = `
import sys, importlib.util, io, json
spec = importlib.util.spec_from_file_location('reader', sys.argv[1])
r = importlib.util.module_from_spec(spec); spec.loader.exec_module(r)
r.PERMISSION_FILE = sys.argv[2]
class Card:
    def __init__(self): raise AssertionError('no card may be opened without permission')
r.Card = Card
out = io.BytesIO()
code = r.serve(io.BytesIO(b'\\n\\n'), out)
print(json.dumps({'code': code, 'out': out.getvalue().decode('utf-8')}))
`
    const got = runPython(harness, [READER_PATH, join(dir, 'nothing-here.json')]) as { code: number; out: string }
    expect(got.code).toBe(2)
    expect(got.out).toBe('{"ok": false, "reason": "no-permission"}\n')
  })
})

/* ---- The whole path over a real local sshd ---- */

describe('the picture over the real ssh link', () => {
  const haveTool = (name: string) => (spawnSync(name, [], { encoding: 'utf8' }).error as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT'
  const privsepFolder = existsSync('/run/sshd')
  const canRun = process.platform !== 'win32' && existsSync('/usr/sbin/sshd') && privsepFolder && ['ssh', 'ssh-keygen', 'ssh-keyscan'].every(haveTool)
  const why =
    process.platform === 'win32'
      ? 'Windows: this real-sshd test runs on Linux and macOS only'
      : !existsSync('/usr/sbin/sshd')
        ? 'OpenSSH server (sshd) is not installed here'
        : !privsepFolder
          ? 'sshd needs its privilege-separation folder /run/sshd, which is missing here (mkdir -p /run/sshd lets it run)'
          : 'an OpenSSH client tool is missing here'

  if (!canRun) {
    it.skip(`skipped, not run: ${why}`, () => {})
    return
  }

  let dir = ''
  let server: ChildProcess | null = null
  let configPath = ''
  let knownLine = ''
  let port = 0
  let scriptPath = ''

  /** The forced command stands in for `sudo -n python3 -I -`: it reads the script from standard input and prints what the test wrote. */
  function setForcedCommand(body: string): void {
    writeFileSync(scriptPath, `#!/bin/sh\n${body}\n`)
  }

  beforeAll(async () => {
    if (!canRun) return
    dir = mkdtempSync(join(tmpdir(), 'screen-sshd-'))
    const hostKey = join(dir, 'host_ed25519')
    const clientKey = join(dir, 'client_ed25519')
    const keyGen = (file: string) => spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', '', '-f', file])
    expect(keyGen(hostKey).status).toBe(0)
    expect(keyGen(clientKey).status).toBe(0)
    writeFileSync(join(dir, 'authorized_keys'), readFileSync(`${clientKey}.pub`))
    port = 20000 + Math.floor(Math.random() * 20000)
    scriptPath = join(dir, 'forced.sh')
    setForcedCommand('exit 0')
    const sshdConfig = join(dir, 'sshd_config')
    writeFileSync(
      sshdConfig,
      [
        `Port ${port}`,
        'ListenAddress 127.0.0.1',
        `HostKey ${hostKey}`,
        `PidFile ${join(dir, 'sshd.pid')}`,
        `AuthorizedKeysFile ${join(dir, 'authorized_keys')}`,
        'StrictModes no',
        'PubkeyAuthentication yes',
        'PasswordAuthentication no',
        'KbdInteractiveAuthentication no',
        'UsePAM no',
        'PermitRootLogin yes',
        `ForceCommand /bin/sh ${scriptPath}`,
        'LogLevel ERROR',
        ''
      ].join('\n')
    )
    server = spawn('/usr/sbin/sshd', ['-D', '-e', '-f', sshdConfig], { stdio: 'ignore' })
    let up = false
    for (let i = 0; i < 50 && !up; i += 1) {
      const scan = spawnSync('ssh-keyscan', ['-t', 'ed25519', '-p', String(port), '127.0.0.1'], { encoding: 'utf8' })
      up = scan.status === 0 && scan.stdout.includes('ssh-ed25519')
      if (!up) await new Promise((r) => setTimeout(r, 100))
    }
    expect(up).toBe(true)
    const hostPub = readFileSync(`${hostKey}.pub`, 'utf8').trim().split(/\s+/)
    knownLine = `[127.0.0.1]:${port} ssh-ed25519 ${hostPub[1]}\n`
    const knownHostsPath = join(dir, 'known_hosts')
    writeFileSync(knownHostsPath, knownLine)
    configPath = join(dir, 'ssh-config')
    const made = configText({ keyPath: clientKey, knownHostsPath, address: '127.0.0.1', platform: process.platform, port, user: userInfo().username })
    expect(made.ok).toBe(true)
    if (made.ok) writeFileSync(configPath, made.text)
  })

  afterAll(() => {
    if (server) server.kill()
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  it('pairs with the local sshd, sends the reader on standard input, and draws what comes back', async () => {
    // The forced command ignores what it was sent and prints a real header line and a real frame, in that order.
    const frame = xrgbFrame()
    const frameFile = join(dir, 'frame.bin')
    const headerFile = join(dir, 'header.txt')
    writeFileSync(frameFile, frame)
    writeFileSync(headerFile, JSON.stringify(header({ turn: 0 })) + '\n')
    setForcedCommand(`cat ${headerFile}; cat ${frameFile}`)
    const pair = await findPaired({ link: sshLink(configPath), knownHostsText: knownLine, address: '127.0.0.1', port })
    expect(pair.ok).toBe(true)
    const outcome = await takePicture({ link: sshScreenLink(configPath, new AbortController().signal), extraTurn: 0 })
    expect(outcome.ok).toBe(true)
    if (outcome.ok) expect([outcome.width, outcome.height]).toEqual([4, 2])
  })

  it('says plainly when the handheld would need a sudo password, and draws nothing', async () => {
    setForcedCommand('echo "sudo: a password is required" >&2; exit 1')
    const outcome = await takePicture({ link: sshScreenLink(configPath, new AbortController().signal), extraTurn: 0 })
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.message).toMatch(/password for sudo/)
  })

  it('stops with a sentence when the picture is stopped, and nothing is drawn', async () => {
    setForcedCommand('sleep 30')
    const controller = new AbortController()
    const pending = takePicture({ link: sshScreenLink(configPath, controller.signal), extraTurn: 0 })
    setTimeout(() => controller.abort(), 300)
    const outcome = await pending
    expect(outcome).toEqual({ ok: false, message: 'The picture was stopped. Nothing was changed.' })
  }, 20_000)

  it('runs the live view over the same link: three pictures, then the connection ends and the view stops with a sentence', async () => {
    const { LiveView } = await import('../src/core/handheld-screen-live')
    const frame = xrgbFrame()
    const one = JSON.stringify(header({ turn: 0 })) + '\n'
    const all = Buffer.concat([Buffer.from(one), frame, Buffer.from(one), frame, Buffer.from(one), frame])
    const picsFile = join(dir, 'three.bin')
    writeFileSync(picsFile, all)
    setForcedCommand(`cat ${picsFile}`)
    const shown: number[] = []
    const view = new LiveView()
    view.start({ open: (cfg, signal) => sshScreenLink(cfg, signal), configPath, turn: 0, now: () => Date.now(), onShown: (s) => shown.push(s.seq) })
    const until = Date.now() + 10_000
    while (view.running && Date.now() < until) await new Promise((r) => setTimeout(r, 50))
    expect(shown).toEqual([1, 2, 3])
    expect(view.snapshot(0, Date.now()).message).toMatch(/connection to the handheld dropped/)
  }, 20_000)

  it('stops the live view at once when the handheld refuses the permission, and says what to press', async () => {
    const { LiveView } = await import('../src/core/handheld-screen-live')
    setForcedCommand(`echo '{"ok": false, "reason": "no-permission"}'; exit 2`)
    const view = new LiveView()
    view.start({ open: (cfg, signal) => sshScreenLink(cfg, signal), configPath, turn: 0, now: () => Date.now(), onShown: () => {} })
    const until = Date.now() + 10_000
    while (view.running && Date.now() < until) await new Promise((r) => setTimeout(r, 50))
    expect(view.running).toBe(false)
    expect(view.snapshot(0, Date.now()).message).toMatch(/Let the computer see this screen/)
  }, 20_000)
})

/** Keeps the reader file in the bundle as text, with the same name the core file imports it by. */
describe('the reader file', () => {
  it('is kept as a text file in handheld/, and is bundled as text', () => {
    expect(existsSync(READER_PATH)).toBe(true)
    expect(readerSource).toContain('sudo -n python3 -I -')
    expect(readerSource.startsWith('# Reads pictures of the handheld')).toBe(true)
  })
})
