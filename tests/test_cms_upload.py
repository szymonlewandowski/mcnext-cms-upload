"""Tests for CMS Upload (offline): the Visualforce tab CmsUpload that sends many files at once into a chosen CMS
workspace folder.

Run: python3 tests/test_cms_upload.py
Background: Apex cannot create CMS content (ConnectApi createManagedContent* answer NotFound, tested in a Winter '27
sandbox), and a Lightning component has no session the REST API accepts. A Visualforce page does ($Api.Session_ID),
so the page's own JavaScript calls the CMS REST API on its own origin: no Apex, no stored credential, the user's own
CMS permissions. The logic lives in plain ES modules in the static resource CmsUpload; their behaviour tests are
in cms_upload.test.mjs (node's test runner), the checks below guard the page, the metadata and the security rules.
"""
import glob
import os
import re
import shutil
import subprocess
import tempfile
import unittest
import xml.etree.ElementTree as ET

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
MD = os.path.join(ROOT, "force-app", "main", "default")
RES = os.path.join(MD, "staticresources", "CmsUpload")
PAGE = os.path.join(MD, "pages", "CmsUpload.page")
NS = {"m": "http://soap.sforce.com/2006/04/metadata"}


def read(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


def modules():
    return sorted(glob.glob(os.path.join(RES, "*.js")))


@unittest.skipUnless(shutil.which("node"), "node is not installed")
class BehaviourTest(unittest.TestCase):
    """The modules' behaviour (API client, files, folders, drop, queue, messages) in node with a fake fetch."""

    def test_node_suite_passes(self):
        with tempfile.TemporaryDirectory() as tmp:
            shutil.copytree(RES, os.path.join(tmp, "CmsUpload"))
            shutil.copy(os.path.join(HERE, "cms_upload.test.mjs"), tmp)
            with open(os.path.join(tmp, "package.json"), "w", encoding="utf-8") as f:
                f.write('{"type": "module"}\n')
            r = subprocess.run([shutil.which("node"), "--test", "--test-reporter=spec", "cms_upload.test.mjs"],
                               cwd=tmp, capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=120)
        self.assertEqual(r.returncode, 0, (r.stdout + r.stderr)[-4000:])
        self.assertRegex(r.stdout, r"pass [1-9]\d*")


class PageTest(unittest.TestCase):
    """The Visualforce page: one session read, no inline logic, the app as a module from the static resource."""

    def setUp(self):
        self.page = read(PAGE)

    def test_session_is_read_once_and_encoded_into_a_data_attribute(self):
        self.assertEqual(self.page.count("$Api.Session_ID"), 1)
        self.assertRegex(self.page, r'data-session="\{!HTMLENCODE\(\$Api\.Session_ID\)\}"')

    def test_no_inline_script(self):
        scripts = re.findall(r"<script\b([^>]*)>(.*?)</script>", self.page, re.S)
        self.assertEqual(len(scripts), 1, scripts)
        attrs, body = scripts[0]
        self.assertEqual(body.strip(), "")
        self.assertIn('type="module"', attrs)
        self.assertIn("{!URLFOR($Resource.CmsUpload, 'app.js')}", attrs)

    def test_lightning_look_and_no_classic_chrome(self):
        self.assertIn("<apex:slds", self.page)
        self.assertIn("slds-scope", self.page)
        for attr in ('showHeader="false"', 'sidebar="false"', 'standardStylesheets="false"'):
            self.assertIn(attr, self.page)
        self.assertIn("{!URLFOR($Resource.CmsUpload, 'app.css')}", self.page)

    def test_hidden_parts_stay_hidden_whatever_their_display_rule(self):
        # found in the browser: `.new-folder { display: flex }` beat the hidden attribute
        css = read(os.path.join(RES, "app.css"))
        self.assertRegex(css, r"#cms-upload \[hidden\]\s*\{\s*display:\s*none\s*!important;")

    def test_an_empty_file_table_is_not_shown(self):
        self.assertRegex(read(os.path.join(RES, "app.css")), r"\.jobs:has\(tbody:empty\)\s*\{\s*display:\s*none;")

    def test_page_is_not_cached_and_warns_to_keep_the_tab_open(self):
        self.assertIn('cache="false"', self.page)
        self.assertRegex(self.page, r'id="busy"[^>]*hidden')
        self.assertIn("Keep this tab open", self.page)

    def test_page_has_the_drop_zone_and_a_keyboard_way_to_pick_files(self):
        self.assertIn('type="file"', self.page)
        self.assertIn("multiple", self.page)
        self.assertRegex(self.page, r'id="dropzone"')
        self.assertRegex(self.page, r'aria-live="polite"')


class DesignTest(unittest.TestCase):
    """Native SLDS 2 look as measured on the CMS content page of a Winter '27 org, not a home-made style."""

    def setUp(self):
        self.page = read(PAGE)
        self.css = read(os.path.join(RES, "app.css"))

    def test_native_slds_patterns(self):
        for pattern in ("slds-file-selector", "slds-file-selector__dropzone", "slds-checkbox_toggle", "slds-progress-bar",
                        "slds-breadcrumb", "slds-tree", "slds-input-has-icon"):
            self.assertIn(pattern, self.page, pattern)

    def test_folder_search_box(self):
        self.assertRegex(self.page, r'<input[^>]*id="folder-search"[^>]*type="search"|<input[^>]*type="search"[^>]*id="folder-search"')
        self.assertIn('id="folder-results"', self.page)

    def test_no_decoration(self):
        self.assertNotRegex(self.css, r"gradient\(")
        self.assertNotRegex(self.css, r"box-shadow:(?!\s*none)(?![^;]*focus)", "no shadows around boxes")

    def test_uses_the_org_values_through_global_styling_hooks(self):
        for hook in ("--slds-g-color-accent-1", "--slds-g-color-border-1", "--slds-g-radius-border-2"):
            self.assertIn(f"var({hook}", self.css, hook)

    def test_the_list_says_what_it_is_and_can_be_cleared(self):
        self.assertIn('id="clear-list"', self.page)
        self.assertIn("Uploads in this session", self.page)

    def test_actions_on_uploaded_files(self):
        for x in ('id="select-all"', 'id="publish-selected"', 'id="copy-selected"', 'id="delete-selected"',
                  'id="selection-count"', 'id="delete-dialog"', 'slds-modal', 'id="copy-dialog"'):
            self.assertIn(x, self.page, x)

    def test_delete_dialog_warns_that_copies_may_live_on_for_30_days(self):
        # the public links are sent with cache-control max-age=2592000 (30 days)
        app = read(os.path.join(RES, "app.js"))
        self.assertRegex(app, r"up to 30 days")

    def test_copy_works_inside_the_lightning_frame(self):
        # the Lightning iframe has no clipboard-write permission: copy falls back to execCommand, then to a dialog
        app = read(os.path.join(RES, "dom.js")) + read(os.path.join(RES, "app.js"))
        self.assertIn("execCommand('copy')", app)
        self.assertIn("copy-dialog", app)

    def test_file_icons_from_the_doctype_sprite(self):
        self.assertIn("doctype-sprite", self.page)


class SecurityTest(unittest.TestCase):
    """What would make the page unsafe to publish: HTML injection, the session in a log, foreign addresses."""

    def test_modules_exist(self):
        names = {os.path.basename(p) for p in modules()}
        for n in ("api.js", "cms.js", "files.js", "folders.js", "folderIndex.js", "dropped.js", "queue.js", "messages.js",
                  "uploads.js", "links.js", "dom.js", "app.js"):
            self.assertIn(n, names)

    def test_no_html_injection_sinks(self):
        sinks = re.compile(r"innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function\(|"
                           r"setTimeout\(\s*['\"`]|setInterval\(\s*['\"`]")
        for p in modules():
            self.assertIsNone(sinks.search(read(p)), os.path.basename(p))

    def test_no_console_output(self):
        for p in modules():
            self.assertIsNone(re.search(r"\bconsole\.", read(p)), os.path.basename(p))

    def test_no_foreign_addresses(self):
        for p in modules():
            for url in re.findall(r"https?://[^\s'\"`)]+", read(p)):
                self.assertTrue(url.startswith("http://www.w3.org/"), f"{os.path.basename(p)}: {url}")

    def test_no_org_specific_ids(self):
        ids = re.compile(r"\b(?:0Zu|9Pu|9Ps|20Y|005|00D|0sN|0jk)[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?\b")
        for p in modules() + [PAGE]:
            self.assertIsNone(ids.search(read(p)), os.path.basename(p))

    def test_svg_is_not_offered(self):
        self.assertNotIn("SVG)", read(PAGE))
        self.assertNotRegex(read(os.path.join(RES, "files.js")), r"\bsvg:\s*\[")

    def test_item_links_send_no_referrer(self):
        self.assertIn("rel: 'noopener noreferrer'", read(os.path.join(RES, "app.js")))

    def test_app_takes_the_session_off_the_page_after_reading_it(self):
        app = read(os.path.join(RES, "app.js"))
        self.assertIn("dataset.session", app)
        self.assertIn("removeAttribute('data-session')", app)

    def test_only_the_api_module_sends_requests(self):
        for p in modules():
            if os.path.basename(p) == "api.js":
                continue
            self.assertIsNone(re.search(r"\bfetch\(|XMLHttpRequest", read(p)), os.path.basename(p))

    def test_no_apex(self):
        self.assertEqual(glob.glob(os.path.join(MD, "classes", "CmsUpload*")), [])

    def test_every_import_resolves_inside_the_resource(self):
        for p in modules():
            for target in re.findall(r"from\s+'([^']+)'", read(p)):
                self.assertTrue(target.startswith("./"), f"{os.path.basename(p)} imports {target}")
                self.assertTrue(os.path.exists(os.path.join(RES, target[2:])), f"{os.path.basename(p)} -> {target}")


class MetadataTest(unittest.TestCase):
    """Tab, permission set, static resource and the install manifest."""

    def xml(self, *parts):
        return ET.parse(os.path.join(MD, *parts)).getroot()

    def test_static_resource_is_a_private_zip(self):
        r = self.xml("staticresources", "CmsUpload.resource-meta.xml")
        self.assertEqual(r.find("m:contentType", NS).text, "application/zip")
        self.assertEqual(r.find("m:cacheControl", NS).text, "Private")

    def test_page_runs_on_the_api_version_the_modules_call(self):
        # the page's session comes from its own API version; the modules call folder-items (new in v68.0)
        api = read(os.path.join(RES, "api.js"))
        version = re.search(r"API_VERSION = '([\d.]+)'", api).group(1)
        meta = self.xml("pages", "CmsUpload.page-meta.xml")
        self.assertEqual(meta.find("m:apiVersion", NS).text, version)

    def test_tab_shows_the_page(self):
        t = self.xml("tabs", "CMS_Upload.tab-meta.xml")
        self.assertEqual(t.find("m:page", NS).text, "CmsUpload")
        self.assertEqual(t.find("m:label", NS).text, "CMS Upload")

    def test_permission_set_grants_the_page_and_the_tab_and_nothing_more(self):
        p = self.xml("permissionsets", "CMS_Upload.permissionset-meta.xml")
        pages = [(x.find("m:apexPage", NS).text, x.find("m:enabled", NS).text) for x in p.findall("m:pageAccesses", NS)]
        self.assertEqual(pages, [("CmsUpload", "true")])
        tabs = [(x.find("m:tab", NS).text, x.find("m:visibility", NS).text) for x in p.findall("m:tabSettings", NS)]
        self.assertEqual(tabs, [("CMS_Upload", "Visible")])
        for broader in ("classAccesses", "userPermissions", "objectPermissions", "fieldPermissions"):
            self.assertEqual(p.findall(f"m:{broader}", NS), [], broader)

    def test_install_and_remove_manifests_list_every_part(self):
        parts = {("ApexPage", "CmsUpload"), ("StaticResource", "CmsUpload"),
                 ("CustomTab", "CMS_Upload"), ("PermissionSet", "CMS_Upload")}
        for name in ("package.xml", "destructiveChanges.xml"):
            m = ET.parse(os.path.join(ROOT, "manifest", name)).getroot()
            got = {(t.find("m:name", NS).text, x.text) for t in m.findall("m:types", NS) for x in t.findall("m:members", NS)}
            self.assertEqual(got, parts, name)
        empty = ET.parse(os.path.join(ROOT, "manifest", "empty-package.xml")).getroot()
        self.assertEqual(empty.findall("m:types", NS), [])

    def test_every_part_in_the_manifest_exists(self):
        for path in ("pages/CmsUpload.page", "staticresources/CmsUpload.resource-meta.xml",
                     "tabs/CMS_Upload.tab-meta.xml", "permissionsets/CMS_Upload.permissionset-meta.xml"):
            self.assertTrue(os.path.exists(os.path.join(MD, path)), path)

    def test_metadata_api_versions_agree(self):
        import json
        with open(os.path.join(ROOT, "sfdx-project.json"), encoding="utf-8") as f:
            project = json.load(f)["sourceApiVersion"]
        page = self.xml("pages", "CmsUpload.page-meta.xml").find("m:apiVersion", NS).text
        self.assertEqual(project, page)
        for name in ("package.xml", "destructiveChanges.xml", "empty-package.xml"):
            m = ET.parse(os.path.join(ROOT, "manifest", name)).getroot()
            self.assertEqual(m.find("m:version", NS).text, page, name)


if __name__ == "__main__":
    unittest.main()
