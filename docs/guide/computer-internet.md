# Use the computer's internet over the USB cable

*Checked against the app's code on 2026-12-31. Not tried on a real handheld yet.*

A handheld with no Wi-Fi can use the internet of your computer. The cable carries it. Nothing is saved on the handheld or the card, and nothing on your computer is changed by the app.

This page is not tried on a real handheld yet. The steps for each computer are based on what the system's own settings say. Read the message on the handheld, and tell us what you see if it does not match.

## What you need

- A USB cable that carries data, not only power.
- A computer that is online, through Wi-Fi or a network cable.
- The handheld plugged into the computer with the cable, and switched on.

## Step 1: turn on the switch on your computer

Each system has one switch that shares the connection. Turn it on before you start on the handheld.

- **Mac:** most likely, open System Settings, then General, then Sharing, then Internet Sharing. The names can differ between macOS versions. Share the connection you use now with the new USB or network port the handheld makes. Look for the port that appears when the cable is in.
- **Windows:** most likely, open Network connections. Open the properties of the connection you use for the internet, then the Sharing tab. Turn on the box that lets other network users use this connection. Windows must show the handheld as a new network adapter. Check that it does.
- **Linux:** most likely, open the network settings, and the connection you use for the internet. Set its IPv4 method to Shared to other computers. Save, then reconnect the cable.

Do not change anything else on the computer. You can turn the switch off again when you are done.

## Step 2: start it on the handheld

1. Open the app on the handheld, and choose Use the computer's internet.
2. Answer **Yes** to start. The default answer is **No**.
3. Choose Mac or Linux, or Windows. Windows uses a different way to connect, so choose the right one.
4. Read the message, turn on the computer's switch, then press OK. Keep the cable in.
5. Wait. The handheld asks the computer for an address, then tests the internet. This takes up to about a minute.

If it works, the screen says **Connected**. An address on the internet answered through the computer. Only then is the connection real. If it fails, the screen says which step failed.

## Step 3: stop it

- Choose **Stop**. Everything the app started is taken back, in the right order.
- Press **B** to go back. This also stops it.
- Leaving the screen stops it. A restart leaves nothing.
- **Check again** tests the connection again. If the cable came out or the internet stopped answering, the app stops the connection for you.

## If it does not work

- **The USB port is not in device mode.** The handheld's USB port has to act as a device for this. This app does not change the port. Nothing was changed.
- **The computer did not answer over the cable.** The sharing switch is probably off, or the cable only charges. Check the switch and the cable.
- **The computer gave no address by DHCP in time.** Check the sharing switch on the computer, then try again.
- **The internet did not answer through the computer.** The computer has no internet, or it does not share it. Check that the computer can open a web page, then try again.

If a Wi-Fi connection is on, the handheld keeps its Wi-Fi route. The computer's connection is used for the test only.

## Connected, but names could not be looked up

Games and updates use names such as github.com. The handheld asks your computer to look them up. The screen tests this too, and says so when it does not work: **Names such as github.com could not be looked up**. The connection is there, but most programs won't reach the internet with it. Turn the sharing switch on your computer off and on again, then choose **Check again**.

## Which way for which computer

The handheld's kernel can make two kinds of network device over USB: one for Mac and Linux (ECM), and one for Windows (RNDIS). The app uses the one you choose. The sources show both kinds are built in. They do not show that every computer accepts every kind, so try the one your computer is listed under above.
