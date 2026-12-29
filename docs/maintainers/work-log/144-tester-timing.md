# 144: Button tester test waits for the app, not a fixed time

What: test/handheld-tester.test.ts. The fake evtest sent presses after a fixed 1.5 s. On a busy computer the app
was still in its start-up drain, which threw them away. The run then ended at its 30 s idle limit, the same length
as the test's kill, so no result file was written.

Fix (test only): the fake waits for text the app has drawn: "Press each button" (first frame, after the drain)
before the presses, and "Did you hear" (sound page, after the tone) before the answer.

Files: test/handheld-tester.test.ts. No app change: the screen drops presses only in the burst before the first
frame, which the person cannot see yet. No lost first press or missing result was found.

Proof: 10 runs under 6 busy loops: 18/18 each. The old file under the same loops failed once (status 143 at 30 s).
Two later runs of the old file passed, so this is a race, not a steady failure.

Not done: the 2 s hold check runs once per read loop; a badly starved app could miss a hold.

If this breaks, look at: the SYNCPAGE lines in the fake evtest, and the text they wait for in
handheld/screens/60-tester.sh (tester_frame, tester_tone).
