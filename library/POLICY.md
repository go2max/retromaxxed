# Shared saves library: policy and take-down

This page says what the shared saves library keeps, what it refuses, how a save is taken out, and what is kept when a
submission is refused. It is written in plain words. It is not legal advice. The general rules of the project are in
[docs/content-policy.md](../docs/content-policy.md); this page adds the rules for the library.

## What may be shared

- A save file made by the app's Share button, for a console the list names (Game Boy Advance for now).
- The save only. Not the game, not a BIOS file, not a program, not an archive, not a save state, and not somebody
  else's save unless they have said yes.
- A save that is clean with VirusTotal and its partners, and that passes the robot's file checks.
- A save that does not carry a name, address, e-mail address, password or key of a person who has not agreed. Check
  for names typed in the game before you send it. The form asks you to tick that you did.

## What happens to a submission

1. The robot checks the file: it must be the app's own zip, the save inside must match its listed size and
   checksum, and it must be the console it says.
2. VirusTotal and its partners check the file for viruses. Only the file is sent, never the form text.
3. The robot lists the save, or refuses it with a plain reason. A refused share can be sent again after the reason
   is fixed.
4. Limits apply per person and per day, so one person can't fill the library. The numbers are in `config.json`.

## Taking a save out

Anyone can ask for a save to be taken out, including the person who sent it, and the owner of a save can object to
it being listed at all.

- **Private request:** open the repository's **Security** tab, choose **Report a vulnerability**, and write
  "takedown request" in the first line. Say which save (its item id, or a link to the listing), why it should go, and
  how to reach you if you want an answer.
- **From the list:** the **Report** button on a save in the app opens a form with the item id filled in. A report
  is public, so do not write personal details in it; use the private request for those.

What happens next:

1. A maintainer adds the save's `id`, `sha256` and `save` to `removed.json` and commits it. The file is then gone from
   the list and from the app. The `save` stops the same save from coming back.
2. The file `files/<sha256>.zip` is deleted in the same commit.
3. The app shows the save as removed, and it disappears from the list the next time the library is opened.
4. We answer within a few days. This is a volunteer project, so we can't promise more than that.

## What is kept, and for how long

Every submission keeps its status in `status.json` and `index.json`, which are public. That is what the app reads.

For refused, stopped and malicious submissions the robot also keeps a short record, so repeated bad submissions can be
seen. That record:

- **keeps:** the GitHub account number and name, the SHA-256 of the file, the day, the result and the plain reason;
- **does not keep:** e-mail addresses, IP addresses, devices or locations;
- **is kept in a private repository** that only maintainers can open;
- **is deleted after 12 months**, one day at a time, by the same robot.

Warning signs (several refusals, the same file from different accounts, a removed file coming back, a name very close
to a known game) ask a person to look. They do not punish by themselves. Confirmed malware is blocked at once.

Anyone can ask what is kept about them, and can object. Write to the maintainers with the same private route as a
takedown request, and write "what is kept" in the first line. There is no public list of names.

## Stopping everything

The owner can stop all publishing with one switch: `"publishing": false` in `library/config.json`. Waiting shares stay
waiting and are tried again when it is turned back on. The app also shows nothing from the library while its address
is empty.

## Games (#302)

- A game is listed as **waiting** until two testers say it works, with no open problem; then it is **tested**. The rules for testers are in `docs/testers.md`.
- A game's source that is missing for two weeks in a row is **source-gone** (weekly check). When it returns, the state goes back by the rule.
- A maker can take a game down at any time with the take-down form. Its file is removed and its checksum stays on the removed list.
- Refused game files are recorded in the private record, as saves are (only the account number, name, checksum, day, result and reason).
