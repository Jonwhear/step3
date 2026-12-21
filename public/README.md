# Case media

Images referenced by content packs are served from here.

| Pack field | Folder | Example value |
|---|---|---|
| `findings[].imageAssetPath` | `public/findings/` | `"ecg/nstemi-lateral.png"` |
| `imaging[].imageAssetPath` | `public/imaging/` | `"cxr/rll-consolidation.png"` |
| `imaging[].thumbnailAssetPath` | `public/imaging/` | `"cxr/rll-consolidation-thumb.png"` |

A path is relative to its folder. An absolute path or a full URL is passed
through unchanged, so an image hosted elsewhere still works.

**Nothing renders when the file is missing.** The app shows the authored text
and omits the image rather than drawing a broken frame, so a pack can be
imported before its media arrives.

## What may go in here

Your own images, and images you hold a licence for. **Not** figures,
radiographs or tracings copied from a question bank, textbook or journal —
same rule as the rest of the content pipeline. The folders below `public/` are
gitignored for exactly that reason: the media stays on your machine and is
never committed.
