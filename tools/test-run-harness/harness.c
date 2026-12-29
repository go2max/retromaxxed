/*
 * Game Test Run native harness (experiment, issue #304).
 * One process, one game. No window, no sound device, no sockets.
 * stdin : "frames N" then lines "P <frame> <button> <0|1>" (button = bit number of the Game Boy / GBA key).
 * stdout: JSON lines in the engine's format: {"t":"samples","items":[[frame,pic,snd,state,pressed],...]}
 *         then {"t":"done","frames":N}, or {"t":"error","reason":"..."}.
 * argv  : harness <game-path> <gb|gba>
 * stderr: timing lines (ignored by the engine).
 * Uses only libmgba. Memory cap: RLIMIT_AS on Linux (no effect on macOS / Windows; the app caps the child heap instead).
 */
#include <mgba/core/core.h>
#include <mgba-util/vfs.h>
#include <mgba-util/audio-buffer.h>
#include <mgba/internal/gb/input.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <fcntl.h>

#ifdef _WIN32
#include <windows.h>
#include <io.h>
#else
#include <time.h>
#include <unistd.h>
#include <sys/resource.h>
#endif

#define MAX_FRAMES (10ULL * 60 * 60 * 60)
#define BATCH 600

#ifdef __APPLE__
/*
 * On the macOS builds libmgba's config.c.o is linked without its mCoreConfigPortableIniPath definition, so the link
 * fails (seen on the macOS runner, issue #304). The harness never reads a portable.ini, so an empty answer, which
 * means "not portable", is the right one. Other platforms use the real function.
 */
void mCoreConfigPortableIniPath(char* out, size_t outLength) {
	if (outLength) out[0] = '\0';
}
#endif

#ifdef _WIN32
/* Windows has no RLIMIT: the engine's child heap limit is the only cap there. */
#define PLATFORM_DUP(fd) _dup(fd)
#define PLATFORM_DUP2(a, b) _dup2(a, b)
#define PLATFORM_FDOPEN(fd) _fdopen(fd, "wb")
#define PLATFORM_OPEN_FLAGS (O_RDONLY | O_BINARY)
static double now_ms(void) {
	LARGE_INTEGER freq, count;
	QueryPerformanceFrequency(&freq);
	QueryPerformanceCounter(&count);
	return (double)count.QuadPart * 1000.0 / (double)freq.QuadPart;
}
#else
#define PLATFORM_DUP(fd) dup(fd)
#define PLATFORM_DUP2(a, b) dup2(a, b)
#define PLATFORM_FDOPEN(fd) fdopen(fd, "w")
#define PLATFORM_OPEN_FLAGS O_RDONLY
static double now_ms(void) {
	struct timespec ts;
	clock_gettime(CLOCK_MONOTONIC, &ts);
	return ts.tv_sec * 1000.0 + ts.tv_nsec / 1e6;
}
#endif

static uint64_t fnv(const void* p, size_t n) {
	const uint8_t* b = p;
	uint64_t h = 1469598103934665603ULL;
	for (size_t i = 0; i < n; i++) {
		h ^= b[i];
		h *= 1099511628211ULL;
	}
	return h;
}

static void hex16(uint64_t v, char out[17]) {
	static const char d[] = "0123456789abcdef";
	for (int i = 15; i >= 0; i--) {
		out[i] = d[v & 15];
		v >>= 4;
	}
	out[16] = 0;
}

static FILE* proto;

static void fail(const char* reason) {
	fprintf(proto, "{\"t\":\"error\",\"reason\":\"%s\"}\n", reason);
	fflush(proto);
	exit(2);
}

int main(int argc, char** argv) {
	int protofd = PLATFORM_DUP(1);
	if (protofd < 0) return 3;
	PLATFORM_DUP2(2, 1); /* libmgba may print to stdout; keep the protocol clean */
#ifdef _WIN32
	_setmode(protofd, _O_BINARY); /* plain \n line ends on Windows too */
#endif
	proto = PLATFORM_FDOPEN(protofd);
	if (!proto) return 3;
	if (argc != 3) fail("usage");
	int isGB = strcmp(argv[2], "gb") == 0;
	int isGBA = strcmp(argv[2], "gba") == 0;
	if (!isGB && !isGBA) fail("unknown system");

#ifndef _WIN32
	struct rlimit rl = { 512UL * 1024 * 1024, 512UL * 1024 * 1024 };
	setrlimit(RLIMIT_AS, &rl); /* Linux: caps address space. Ignored where unsupported. */
#endif

	double t0 = now_ms();
	unsigned long long frames = 0;
	if (scanf("frames %llu", &frames) != 1 || frames == 0 || frames > MAX_FRAMES) fail("bad frame count");
	/* presses, sorted by frame */
	size_t cap = 1024, np = 0;
	unsigned long long* pf = malloc(cap * sizeof *pf);
	int* pb = malloc(cap * sizeof *pb);
	int* pd = malloc(cap * sizeof *pd);
	if (!pf || !pb || !pd) fail("out of memory");
	char tag[4];
	while (scanf("%3s", tag) == 1) {
		if (strcmp(tag, "P") != 0) fail("bad plan");
		unsigned long long f;
		int b, d;
		if (scanf("%llu %d %d", &f, &b, &d) != 3) fail("bad press");
		if (b < 0 || b > 9 || f >= frames) fail("bad press");
		if (np == cap) {
			cap *= 2;
			pf = realloc(pf, cap * sizeof *pf);
			pb = realloc(pb, cap * sizeof *pb);
			pd = realloc(pd, cap * sizeof *pd);
			if (!pf || !pb || !pd) fail("out of memory");
		}
		pf[np] = f; pb[np] = b; pd[np] = d; np++;
	}

	struct VFile* vf = VFileOpen(argv[1], PLATFORM_OPEN_FLAGS);
	if (!vf) fail("cannot open game");
	struct mCore* core = mCoreFindVF(vf);
	if (!core) fail("not a Game Boy or GBA game");
	if (!core->init(core)) fail("core init failed");
	unsigned w = 240, h = 160; /* largest GB/GBA screen; GB uses 160x144 of it */
	mColor* pixels = calloc((size_t)w * h, sizeof(mColor));
	if (!pixels) fail("out of memory");
	core->setVideoBuffer(core, pixels, w); /* must be set before loadROM, or nothing is drawn */
	mCoreInitConfig(core, "rk-test"); /* a port name only; no config file is read here */
	if (!core->loadROM(core, vf)) fail("cannot load game");
	core->reset(core);
	core->currentVideoSize(core, &w, &h);
	struct mAudioBuffer* ab = core->getAudioBuffer(core);
	int16_t* snd = malloc(sizeof(int16_t) * 2 * 8192); /* 8192 stereo frames */
	if (!snd) fail("out of memory");
	double t1 = now_ms();

	fprintf(proto, "{\"t\":\"ready\"}\n");
	fflush(proto);

	uint16_t items_n = 0;
	static char buf[BATCH][96];
	size_t pi = 0;
	uint32_t held = 0;
	int firstFrame = 1;
	double tFirst = 0;
	for (unsigned long long f = 0; f < frames; f++) {
		int pressedNow = 0;
		while (pi < np && pf[pi] == f) {
			/* a press or release changes the held keys on this frame */
			if (pd[pi]) held |= (1u << pb[pi]);
			else held &= ~(1u << pb[pi]);
			pressedNow = 1;
			pi++;
		}
		core->setKeys(core, held);
		core->runFrame(core);
		if (firstFrame) { tFirst = now_ms(); firstFrame = 0; }

		char hp[17], hs[17], hst[17];
		hex16(fnv(pixels, (size_t)w * h * sizeof(mColor)), hp);
		size_t avail = mAudioBufferAvailable(ab);
		size_t got = avail > 8192 ? 8192 : avail; /* counts stereo frames */
		size_t n = mAudioBufferRead(ab, snd, got);
		/* silence is one fixed value, whatever the buffer length; only real sound counts as a change */
		int loud = 0;
		for (size_t i = 0; i < 2 * n; i++) if (snd[i]) { loud = 1; break; }
		hex16(loud ? fnv(snd, 2 * n * sizeof(int16_t)) : 0, hs);
		uint8_t wram[8192];
		uint32_t base = isGB ? 0xC000 : 0x03000000;
		for (size_t i = 0; i < sizeof wram; i++) wram[i] = (uint8_t) core->busRead8(core, base + (uint32_t)i);
		hex16(fnv(wram, sizeof wram), hst);

		snprintf(buf[items_n], sizeof buf[0], "[%llu,\"%s\",\"%s\",\"%s\",%d]", f, hp, hs, hst, pressedNow);
		items_n++;
		if (items_n == BATCH || f + 1 == frames) {
			fprintf(proto, "{\"t\":\"samples\",\"items\":[");
			for (uint16_t i = 0; i < items_n; i++) fprintf(proto, i ? ",%s" : "%s", buf[i]);
			fprintf(proto, "]}\n");
			fflush(proto);
			items_n = 0;
		}
	}
	fprintf(proto, "{\"t\":\"done\",\"frames\":%llu}\n", frames);
	fflush(proto);
#ifdef _WIN32
	fprintf(stderr, "timing load_ms=%.1f first_frame_ms=%.1f run_ms=%.1f\n", t1 - t0, tFirst - t0, now_ms() - t1);
#else
	struct rusage ru;
	getrusage(RUSAGE_SELF, &ru);
	fprintf(stderr, "timing load_ms=%.1f first_frame_ms=%.1f run_ms=%.1f max_rss_kb=%ld\n",
	        t1 - t0, tFirst - t0, now_ms() - t1, ru.ru_maxrss);
#endif
	core->deinit(core);
	free(pixels); free(snd); free(pf); free(pb); free(pd);
	return 0;
}
