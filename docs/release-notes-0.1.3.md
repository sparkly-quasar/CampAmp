Download the music you bought on Bandcamp into one folder, sorted by artist and album, and pick several releases at once.

## What's new

- **Download what you bought.** In **Local files**, a new **Download from Bandcamp** section. Choose the folder (it starts as `Music/CampAmp`) and the format: FLAC, AIFF, WAV, ALAC, MP3 320 or V0, AAC or Ogg. Then press **Download N owned, not on disk**. Each album gets its own folder, `Artist/Album`, and single tracks go in `Artist/Tracks`. Downloads show up as **On disk** straight away, play from the file, and go into your DJ exports. You can also use **File → Download My Collection…**, or **Download from Bandcamp** in a release's menu.
- **Pick several releases at once.** In **Collection**, press **Select**. Click a release to pick it, or Shift-click to pick everything in between. **Cmd+A** picks everything shown, and **Pick the N not on disk** does what it says. Then press **Download N picked**. Your picks stay when you change the search, so you can pick from `tag:techno`, then from `tag:dub`, and download them together. **Play** and **Make playlist** use your picks too. Press **Esc** when you're done.
- **How it downloads.** CampAmp does what you would do by hand, through your own Bandcamp sign-in. Your collection page on Bandcamp has a download link for each purchase, and **Sync** now keeps them. For each release, CampAmp opens its download page out of sight, picks your format, waits while Bandcamp prepares the file, saves it and unzips it. It downloads one release at a time with a short pause between, and slows down if Bandcamp asks it to. You can stop any time and keep using CampAmp while it works.
- **Careful with your files.** CampAmp only adds files. It never replaces a file that's already there. A zip holding a file that tries to land outside its own folder is refused. Your download links are kept apart from your library, so **Back Up Library** doesn't include them, and unlinking your fan page forgets them.

## Before your first download

1. Sign in to Bandcamp in **Dig**.
2. Press **Sync** in **Collection**, so CampAmp picks up a download link for each purchase. Until then, CampAmp says which releases it has no link for yet.
3. Download one release first, from its menu, to check it works with your account.

## Updating

From 0.1.1 or later, CampAmp offers this update when it starts (or choose **File → Check for Updates…**). Choose **Install and Restart**.

For a fresh install: open `CampAmp-0.1.3-arm64.dmg` and drag **CampAmp** into **Applications**. If macOS says it can't verify the app, click **Done**, then go to **System Settings → Privacy & Security** and click **Open Anyway**. If it says the app **"is damaged and can't be opened"**, run this once in Terminal:

```sh
xattr -dr com.apple.quarantine /Applications/CampAmp.app
```

This build is for Apple Silicon Macs (M1 and later) and isn't code-signed or notarized by Apple.

## Known limits

- Downloads haven't been tried against bandcamp.com yet. They read Bandcamp's pages the same way [Batchcamp](https://github.com/hyphmongo/batchcamp), a browser extension that bulk-downloads Bandcamp purchases, does. If a download fails with "the download page didn't open", sign in to Bandcamp in Dig and retry.
- A big collection takes a while, since CampAmp downloads one release at a time.
- The download list doesn't survive quitting CampAmp. Press **Download** again and it picks up whatever still isn't on disk.
- Bandcamp gives no downloads until your email address is verified with them. CampAmp tells you if that's the problem.
