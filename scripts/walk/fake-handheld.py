# A stand-in for the handheld's end of the screen link, for the window walk (scripts/walk/live-view.mjs).
# It loads the real reader (handheld/screen-reader.py), so the request loop and the permission check are the real ones.
# Only the screen read is replaced: it makes a picture that changes on every request. Standard library only.
# Usage: python3 -I fake-handheld.py <reader.py> <permission file>
import importlib.util
import sys

spec = importlib.util.spec_from_file_location('reader', sys.argv[1])
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)
r.PERMISSION_FILE = sys.argv[2]
r.Card = lambda *args, **kwargs: None
WIDTH, HEIGHT = 320, 240
count = [0]


def fake_read_picture(card):
    count[0] += 1
    stride = WIDTH * 4
    frame = bytearray(stride * HEIGHT)
    for y in range(HEIGHT):
        row = y * stride
        for x in range(WIDTH):
            at = row + x * 4
            frame[at] = (x + count[0] * 7) & 255
            frame[at + 1] = y & 255
            frame[at + 2] = (count[0] * 13 + x // 4) & 255
    header = {'ok': True, 'width': WIDTH, 'height': HEIGHT, 'format': 'xrgb8888', 'stride': stride, 'turn': 0,
              'screen': [WIDTH, HEIGHT], 'crtc': 40, 'plane': 10, 'blended': False, 'notes': []}
    return header, bytes(frame)


r.read_picture = fake_read_picture
# The forced command gets the bootstrap line and the script first, as the real command does. The script is not run:
# the reader module above is the one used.
length = int(sys.stdin.buffer.readline())
sys.stdin.buffer.read(length)
sys.exit(r.serve(sys.stdin.buffer, sys.stdout.buffer))
