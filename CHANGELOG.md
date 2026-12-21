# Changelog

## 1.0.0 (2026-12-21)

First public version.

- CMS Upload tab: choose a workspace and a folder (tree or folder search, new folder), drop many files or whole
  folders; subfolders are found or created, keeping the structure.
- Checks in the browser before sending: file type, 40 MB limit, image signature (a renamed file is refused), SVG
  refused, system files skipped.
- Three uploads at a time, Retry for a failed file. A server error 500 or 503 is tried again on its own (after 1.5 s,
  then 5 s). A request that may have been saved (time-out, lost connection, 502, 504) is never repeated on its own.
- Publish after upload, chosen per batch. Publish and unpublish go in slices of 25 with a 3-minute limit each. Each
  slice shows as published as soon as the CMS confirms it.
- Actions on the list: Publish, Copy link (the direct link CMS File Links copies), Delete (unpublishes first, then
  moves the files to the Recycle Bin), Open in the CMS, Clear list.
- Copy links reads delivery records 50 content keys per call, the most the API takes.
