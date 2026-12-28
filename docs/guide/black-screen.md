# Black screen

A black screen has many causes. The app's **Black screen helper** asks two questions, checks the card, and says what is most likely wrong. It changes nothing.

*Checked against the app's code on 2026-12-28. Not tried on a real handheld yet.*

## Steps

1. Plug the card into your computer. Do not write anything to it.
2. Open the **Tools** tab, then **Black screen helper**.
3. Answer what the handheld shows: nothing at all, the logo then black, sound but no picture, or a blinking light.
4. Answer what changed just before it stopped. Choose "I'm not sure" if you do not know.
5. Read the cause the app gives. It says how sure it is.

The app always says "most likely". It never says a card is certainly fine, even when every file is present.

## Things to try, in order

- **If the model is wrong,** choose the right one in the **Hardware** tab. Hardware files are the small files that tell the system which screen and parts your handheld has.
- **If it restarts or waits,** wait for the time in your system's notes. Do not pull the power only because it restarts.
- **If it is still stuck,** use the Black screen helper again, and read its answer.
- **If the picture worked when you made a backup,** the app compares the start-up files with that backup. It names the files that are missing or changed, and the steps to copy them back by hand. It can't copy them back for you yet.

## A warning about clones

Some V20 clones are reported to risk permanent speaker damage under arkos4clone. Check the board before you use that image.

## If nothing helps

Make a help bundle, and ask for help. See [Ask for help safely](ask-for-help.md).
