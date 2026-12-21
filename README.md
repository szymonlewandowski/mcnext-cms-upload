# CMS Upload for Marketing Cloud Next

Drop many files, or whole folders, into a chosen folder of the Salesforce CMS. They upload straight away.

The standard CMS page takes one file at a time. A bulk import needs a ZIP, an import job and an email to wait for.
This repo adds a tab where a marketer picks a workspace and a folder and drops files there. Each file becomes a CMS
item in that folder, and a dropped folder keeps its subfolders.

If you have only images, or cannot install anything in the org, the browser tool [Bulk Image Import](https://szymonlewandowski.pl/tools/mc-next-bulk-image-import) builds a ZIP for the CMS Import content feature. It uploads nothing by itself.

![CMS Upload tab in the Marketing app](docs/img/cms-upload-tab.png)

## What you get

- **Destination.** A workspace picker and a folder tree, with arrow keys and Enter as in any SLDS tree.
  **New folder** creates a folder under the selected one.
- **Folder search.** Type part of a folder name; letter case and accents do not matter. The CMS search API finds
  content only, never folders, so the first search reads the workspace's folder tree (at most 2,000 folders) and
  searches it in the browser.

  ![Folder search](docs/img/folder-search.png)
- **Drop zone.** It takes files and whole folders. **Upload files** and **Upload a folder** do the same from the
  keyboard.
- **Folders keep their structure.** `Black Friday/Docs/terms.pdf` ends up as `<target>/Black Friday/Docs/terms.pdf`.
  Existing folders are reused, and a missing one is created once, even when many files need it at the same time.
  Names are matched the way the CMS matches them, ignoring letter case and Unicode form.
- **Checks before anything is sent:**
  - PNG, JPG, GIF and WebP become images. PDF, Office files, CSV, TXT, ZIP, MP4, WAV, M4A and MP3 become documents.
  - The MIME type comes from the extension, not from the browser.
  - An image must really be the format its name says. The CMS itself would store a JPEG renamed to `.png` as a PNG.
  - SVG is refused, because it can carry scripts onto public links and email clients do not show it.
  - Empty files, system files (`.DS_Store`, `Thumbs.db`, Office lock files), other file types and files over 40 MB
    are skipped, with the reason shown.
- **Upload.** Three files at a time. Each row shows Waiting, Uploading, Uploaded or Published, or the reason it
  failed, with **Retry**.
  - A server error 500 or 503 saved nothing, so the page sends that file again by itself, after 1.5 s and then 5 s.
  - A request that may have been saved is never repeated on its own: a time-out, a lost connection, or a gateway
    error 502 or 504. Its row says "Not confirmed", so check the folder before a Retry makes a second copy.
- **Publish after upload.** A switch, remembered per batch: turning it on later never publishes earlier drafts.
  Publishing goes in slices of 25 items, each with a 3-minute limit, because the CMS publishes slowly. A slice shows
  as Published as soon as the CMS confirms it.
- **Actions on the list.** Tick files, or all of them in the header:
  - **Publish** publishes the chosen drafts.
  - **Copy links** copies the direct link of each published file, the link to put in an email (see below).
  - **Delete** asks first. Published files are unpublished first, and every file goes to the Recycle Bin for 15
    days. If unpublishing fails part way, only the files still published stay out of the delete.
  - **Open** opens the item in the CMS.
  - **Clear list** removes finished rows. Files still uploading or waiting to be published stay.

![The upload list: uploaded, published, skipped and refused files](docs/img/upload-list.png)

## Before you install

- You need Marketing Cloud Next (Marketing Cloud on Core) with the CMS, on **API v68.0 (Winter '27)** or later. The
  folder tree uses `connect/cms/folders/{id}/folder-items`, which is new in v68.0.
- Each user needs:
  - **The user permission API Enabled.** The page calls the REST API with the user's own session; standard
    marketing profiles have it.
  - **A role in the CMS workspace that can add content.** To publish, the role needs Publish: Content Manager and
    Content Admin have it, Content Author does not. A workspace without a role for the user is not listed.
- Install in a sandbox first.
- You need the [Salesforce CLI](https://developer.salesforce.com/tools/salesforcecli) and an admin login.

## Install

```bash
git clone https://github.com/szymonlewandowski/mcnext-cms-upload.git
cd mcnext-cms-upload
sf org login web -a my-org                      # add -r https://test.salesforce.com for a sandbox

# 1. check without changing anything
sf project deploy start --manifest manifest/package.xml -o my-org --dry-run

# 2. install
sf project deploy start --manifest manifest/package.xml -o my-org

# 3. give yourself access
sf org assign permset -n CMS_Upload -o my-org
```

There is no Apex, so the deploy runs no tests, in production too.

Then:

1. Assign the permission set **CMS Upload** to the marketers who should see the tab (Setup, Permission Sets, CMS
   Upload, Manage Assignments).
2. Open the App Launcher (the nine dots) and search **CMS Upload**. To keep it in the navigation bar of the
   Marketing app, click the pencil at the right end of the bar, then **Add More Items**, then **CMS Upload**. An
   admin can add it for everybody in Setup, App Manager.

## Remove

```bash
# unassign the permission set from every user first (Setup, Permission Sets, CMS Upload, Manage Assignments)
sf project deploy start --manifest manifest/empty-package.xml \
  --post-destructive-changes manifest/destructiveChanges.xml -o my-org
```

The tool stores no data of its own. Files you uploaded stay in the CMS.

## The direct link

**Copy links** gives the same address as **Copy direct link** in
[CMS File Links](https://github.com/szymonlewandowski/mcnext-cms-file-links):

```
https://<domain>.cdn.salesforce-experience.com/cms/delivery/media/<content key>?channelId=<channel id>&oid=<org id>&v=<published time>
```

- It is built from the file's delivery record in the workspace's public channel (type `UserPermission`, called
  "Marketing Messages" in a standard setup). A workspace without that channel has no links.
- It opens without a login, works as the `src` of an `<img>`, and downloads other files.
- `v` makes one address per publication, so copy the link again after you publish a new file version.
- Inside the Lightning frame the browser blocks the clipboard API, so the page copies another way. If that fails,
  the links appear in a box ready to copy.

## What it does in your org (security notes)

- **Your own permissions.** Every request runs as the signed-in user, with that user's CMS workspace roles. The page
  cannot do anything the user could not do in the CMS.
- **What is installed:** a Visualforce page, `CmsUpload`, whose scripts are plain ES modules in the private static
  resource `CmsUpload`. Also one tab and one permission set. No Apex, no Named Credential, no connected app, no
  remote site setting.
- **The session stays on the page:**
  - The page HTML-encodes the session into one data attribute; the script reads it once and removes it from the DOM.
  - It is sent only in the `Authorization` header to `/services/data/v68.0/<resource>` on the page's own origin. No
    cookies go with it, and a redirect is an error, so the header never travels on.
  - The API module refuses anything that is not a plain resource path: no scheme, host, `..`, query or fragment.
  - The session never appears in messages, logs or URLs, and it is never handed to Apex or to a Lightning
    component.
- **No HTML injection.** File names, folder names and server messages are shown as text only. The offline tests fail
  on `innerHTML`, `eval`, `document.write` and similar in any module.
- **The page is not cached** (`cache="false"`).
- **Permission set `CMS Upload`** opens the page and shows the tab, and grants nothing more.

For admins:

- **Turn on clickjack protection** for customer Visualforce pages with headers disabled (Setup, Session Settings), so
  another site cannot frame the page. The tab still works inside Lightning.
- **API Enabled.** The permission set only opens the page, but the page needs the user permission API Enabled.
  That permission also lets the user reach the API with other tools for everything they can already see.
- **Publishing reaches every channel of the workspace,** which can include public sites. PDFs, Office files and ZIPs
  get public links too.
- **Deleting does not pull back copies already fetched.** The public links are sent with a 30-day cache time
  (`max-age=2592000`). A browser or the CDN that fetched a file before can keep showing its copy that long.
- **API limits.** Each file costs at least one call against the org's daily API limit, plus a few for folders.
- **Never add the page to a Site or an Experience Cloud site.** It is meant for signed-in users only.
- **The static resource holds the code that uses the session.** Change it only through review, with the tests green.

## Known limits

- Tested on sandboxes (Winter '27, API 68.0) in Chromium, with an admin user. **Not tested** on a production org, in
  Safari or Firefox (dropping whole folders), or with the Content Author and Content Manager roles.
- **File size:** 40 MB per file is the largest size tested (23 s).
- **Duplicates:** dropping the same file twice creates two items with the same title, as the CMS allows that.
  Replacing an item with a new file version is not offered yet.
- **Folder column:** it shows the path as dropped, even when the file went into an existing folder whose name
  differs in letter case.
- **Keep the tab open.** Leaving the tab, or switching app in Lightning, stops uploads still running. The page warns
  while it works.

## How it works

Apex cannot do this. `ConnectApi` cannot create CMS content with a file (the create methods answer `NotFound`), and
Apex has no CMS folder methods. A Lightning web component has no session the REST API accepts. A Visualforce page
does (`$Api.Session_ID`), so the page's own JavaScript calls the CMS REST API on its own origin.

| Step | REST call |
| --- | --- |
| workspaces | `GET connect/cms/spaces?page=&pageSize=` |
| folder tree | `GET connect/cms/folders/{id}/folder-items?page=&pageSize=` (only `folderType: Standard` folders are shown) |
| new folder | `POST connect/cms/folders {name, parentFolderId}` |
| upload | `POST connect/cms/contents`, multipart: `ManagedContentInputParam` (JSON as a plain form field) and the file as `contentData` |
| publish | `POST connect/cms/contents/publish {contentIds}`, 25 Ids per call |
| copy link | `GET connect/cms/spaces/{id}/channels` (the `UserPermission` channel), `GET connect/cms/delivery/channels/{channel}/contents?contentKeys=…` (at most 50 keys per call) and one full record for the CDN address |
| delete | `POST connect/cms/contents/unpublish {contentIds}` (25 Ids per call) for published files, then `DELETE connect/cms/contents/variants/{variantId}` |

## Develop

```
force-app/main/default/
  pages/CmsUpload.page                       the page: markup only, one module script
  staticresources/CmsUpload/
    api.js            the only module that sends requests: same origin, resource paths only, time limits, ApiError
    cms.js            the CMS calls above; every Id is checked before it goes into an address
    files.js          type rules, size limit, title, image signature check
    folders.js        find-or-create of subfolders, one request per folder even under parallel uploads
    folderIndex.js    folder search: reads the folder tree, matching that ignores case and accents
    uploads.js        batches: target, Publish choice and folder resolver per batch; retries; publishing
    queue.js          concurrency, order, isolated failures, retry
    dropped.js        reads dropped folders
    messages.js       plain-language error messages
    links.js          the direct link (the CMS File Links format)
    dom.js, app.js    the page: elements built with textContent and createElement, never HTML strings
    app.css           SLDS 2 values through the global styling hooks
  tabs/CMS_Upload.tab-meta.xml
  permissionsets/CMS_Upload.permissionset-meta.xml
docs/img/                 screenshots used in this README
tests/
  test_cms_upload.py      offline checks: page, security rules, metadata; runs the node suite
  cms_upload.test.mjs     module behaviour with a fake fetch (node's own test runner)
manifest/                 package.xml, destructiveChanges.xml, empty-package.xml
```

Tests without an org (Python 3 and Node.js 20 or later):

```bash
python3 tests/test_cms_upload.py
```

## License

MIT, see [LICENSE](LICENSE). No warranty; not a Salesforce product. Found a security problem? Open a private
security advisory on GitHub instead of a public issue.
