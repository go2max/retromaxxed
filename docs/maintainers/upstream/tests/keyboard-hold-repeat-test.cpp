// Standalone check of KeyboardHoldRepeat. Build: g++ -std=c++14 -I<esfcamod>/es-core/src/guis khr_test.cpp
#include "KeyboardHoldRepeat.h"
#include <cstdio>
#include <vector>

static int failures = 0;
#define CHECK(cond) do { if (!(cond)) { std::printf("FAIL line %d: %s\n", __LINE__, #cond); failures++; } } while (0)

// Simulate frames of 16 ms; return the time (ms after press) of each step.
static void run(KeyboardHoldRepeat& k, int fromMs, int toMs, int frame, std::vector<int>& when)
{
	for (int t = fromMs + frame; t <= toMs; t += frame)
	{
		int n = k.update(frame);
		for (int i = 0; i < n; i++) when.push_back(t);
	}
}

int main()
{
	// 1. Tap: press then release after 60 ms moves nothing extra.
	{
		KeyboardHoldRepeat k; std::vector<int> w;
		k.press(1, 0); run(k, 0, 60, 16, w); k.release(1, 0); run(k, 60, 2000, 16, w);
		CHECK(w.empty());
		CHECK(!k.isHolding());
	}
	// 2. Hold: first extra step at about 500 ms, then steady steps about 114 ms apart.
	{
		KeyboardHoldRepeat k; std::vector<int> w;
		k.press(0, 1); run(k, 0, 1500, 16, w);
		CHECK(!w.empty());
		CHECK(w[0] >= 500 && w[0] <= 516);
		for (size_t i = 1; i < w.size(); i++) {
			int gap = w[i] - w[i - 1];
			CHECK(gap >= 112 && gap <= 128);
		}
		CHECK(w.size() >= 8 && w.size() <= 10); // (1500-500)/114 is about 8.7
	}
	// 3. Release stops the glide at once.
	{
		KeyboardHoldRepeat k; std::vector<int> w;
		k.press(-1, 0); run(k, 0, 900, 16, w); size_t before = w.size();
		k.release(-1, 0); run(k, 900, 3000, 16, w);
		CHECK(w.size() == before);
	}
	// 4. Releasing a different direction does not stop the held one.
	{
		KeyboardHoldRepeat k; std::vector<int> w;
		k.press(1, 0); k.release(0, 1); CHECK(k.isHolding());
	}
	// 5. Stop (closing or leaving the keyboard) halts steps.
	{
		KeyboardHoldRepeat k; std::vector<int> w;
		k.press(0, -1); run(k, 0, 800, 16, w); size_t before = w.size();
		k.stop(); run(k, 800, 3000, 16, w);
		CHECK(w.size() == before);
		CHECK(k.update(1000) == 0);
	}
	// 6. Pressing a new direction restarts the delay.
	{
		KeyboardHoldRepeat k; std::vector<int> w;
		k.press(1, 0); run(k, 0, 400, 16, w); k.press(0, 1); run(k, 400, 800, 16, w);
		CHECK(w.empty()); // 400 ms after the new press: still inside the delay
		CHECK(k.dx() == 0 && k.dy() == 1);
	}
	// 7. Large frame (a hitch of 2 s) gives the right number of steps, not a runaway.
	{
		KeyboardHoldRepeat k;
		k.press(1, 0);
		int n = k.update(2000);
		CHECK(n >= 13 && n <= 14); // (2000-500)/114 is about 13.2
	}
	// 8. press(0,0) is a stop.
	{
		KeyboardHoldRepeat k; k.press(1, 0); k.press(0, 0); CHECK(!k.isHolding());
	}
	std::printf(failures ? "%d FAILED\n" : "all passed\n", failures);
	return failures ? 1 : 0;
}
