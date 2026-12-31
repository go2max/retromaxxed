// Standalone check of SearchByConsole. Build: g++ -std=c++14 -I<upstream>/es-app/src search-by-console-test.cpp
#include "SearchByConsole.h"
#include <cstdio>

static int failures = 0;
#define CHECK(cond) do { if (!(cond)) { std::printf("FAIL line %d: %s\n", __LINE__, #cond); failures++; } } while (0)

int main()
{
	std::vector<int> none;
	CHECK(SearchByConsole::totalMatches(none) == 0);
	CHECK(SearchByConsole::consolesWithMatches(none).empty());
	CHECK(SearchByConsole::stepConsole(none, 0, 1) == -1);

	// Four consoles in list order: SNES 4, NES 0, GB 2, PSX 3.
	std::vector<int> c = { 4, 0, 2, 3 };
	CHECK(SearchByConsole::totalMatches(c) == 9);

	auto with = SearchByConsole::consolesWithMatches(c);
	CHECK(with.size() == 3);
	CHECK(with[0] == 0 && with[1] == 2 && with[2] == 3);

	// Forward steps skip the empty console and wrap at the end.
	CHECK(SearchByConsole::stepConsole(c, 0, 1) == 2);
	CHECK(SearchByConsole::stepConsole(c, 2, 1) == 3);
	CHECK(SearchByConsole::stepConsole(c, 3, 1) == 0);
	// Backward steps skip the empty console and wrap at the start.
	CHECK(SearchByConsole::stepConsole(c, 0, -1) == 3);
	CHECK(SearchByConsole::stepConsole(c, 3, -1) == 2);
	CHECK(SearchByConsole::stepConsole(c, 2, -1) == 0);

	// Starting on an empty console still moves to a console with a match.
	CHECK(SearchByConsole::stepConsole(c, 1, 1) == 2);
	CHECK(SearchByConsole::stepConsole(c, 1, -1) == 0);

	// Only one console with a match: stepping stays on it.
	std::vector<int> one = { 0, 0, 5 };
	CHECK(SearchByConsole::stepConsole(one, 2, 1) == 2);
	CHECK(SearchByConsole::stepConsole(one, 2, -1) == 2);

	// Nothing matches: no console, zero total.
	std::vector<int> zeros = { 0, 0, 0 };
	CHECK(SearchByConsole::totalMatches(zeros) == 0);
	CHECK(SearchByConsole::consolesWithMatches(zeros).empty());
	CHECK(SearchByConsole::stepConsole(zeros, 1, 1) == -1);

	// Large counts (30 consoles of 10,000 games) add up.
	std::vector<int> big(30, 10000);
	CHECK(SearchByConsole::totalMatches(big) == 300000);

	if (failures == 0) std::printf("all passed\n");
	return failures ? 1 : 0;
}
