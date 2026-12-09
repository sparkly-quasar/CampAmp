Playlists that work both ways with Bandcamp, playback fixes, and an export for DJ software.

## What's new

- **Playback fixes.** Tracks in playlists could all skip with "has no preview on Bandcamp". CampAmp now copes with releases whose Bandcamp address changed (custom domains, renamed releases), with stream links written the older ways, and with track titles an artist has since edited. When something still won't play, the message says why: the artist turned streaming off for that track, or Bandcamp's page gave CampAmp no streams (open the release in Dig and press Play there to check).
- **Better sound for music you own.** When you're signed in, Bandcamp gives owners a higher-quality stream (MP3 V0) of what they bought. CampAmp plays that first, and falls back to the standard stream if it won't play.
- **Your Bandcamp playlists, in CampAmp.** **Sync** now also brings in the playlists from your Playlists tab on Bandcamp. There's also **File → Import My Bandcamp Playlists**, an **Import to CampAmp** button on any Bandcamp playlist page in Dig, and a **↓ CampAmp** button next to every playlist link. A playlist brought in this way follows Bandcamp's: changes you make in the Bandcamp app come over the next time CampAmp reads it.
- **Put a playlist on Bandcamp.** Bandcamp only lets you build playlists in its phone app, so CampAmp can't make one for you, but it can make it quicker. Open a playlist and choose **Put on Bandcamp** for the steps and a track-by-track checklist. **Copy the list** puts it on your clipboard to paste somewhere you can read it on your phone. When you open the finished playlist in Dig, CampAmp ticks off what's there, and again each time you reload it after adding more. Make it public on Bandcamp to share its link.
- **Export for DJ software.** On a playlist, **Export → For DJ Software** saves a playlist file of your own music files (the ones CampAmp has matched in **Local files**), which Rekordbox, Serato and Traktor can import. Anything you haven't downloaded yet is listed, so you know what to get.
- **Long playlists come in whole.** Bandcamp's page only holds the first part of a long playlist. CampAmp now scrolls through it in Dig, the way you would, and keeps every track the page loads, with a progress bar while it works. A 357-track playlist arrives as 357 tracks.
- **Honest playlist sizes.** A playlist's header and sidebar count tracks, not releases, so a playlist of 53 albums no longer reads as "53 items". **Sync** now reads the track lists of your whole collection, so the running time covers every track. If a release's track list hasn't been read yet, the header says how many, and gives the time as "at least".
- **Collection, explained.** **Play all** and **Shuffle** buttons on Collection, and a short card (close it once you've read it) on what you can do there.

## Updating

From 0.1.1, CampAmp offers this update when it starts (or choose **File → Check for Updates…**). Choose **Install and Restart**.

From 0.1.0, or for a fresh install: open `CampAmp-0.1.2-arm64.dmg` and drag **CampAmp** into **Applications**. If macOS says it can't verify the app, click **Done**, then go to **System Settings → Privacy & Security** and click **Open Anyway**. If it says the app **"is damaged and can't be opened"**, run this once in Terminal:

```sh
xattr -dr com.apple.quarantine /Applications/CampAmp.app
```

This build is for Apple Silicon Macs (M1 and later) and isn't code-signed or notarized by Apple.

## Known limits

- Long Bandcamp playlists and large collections load at scrolling speed, so the first Sync after updating takes longer. If loading a playlist stops short (say, Bandcamp's page changes), CampAmp says how many tracks it got.
- Apple Music, Spotify and other services can't be imported. CampAmp plays Bandcamp's streams, so it works with music that's on Bandcamp.
- Sign in to Bandcamp in Dig for the higher-quality streams and for private playlists.
