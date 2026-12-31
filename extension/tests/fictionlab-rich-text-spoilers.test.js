import test from "node:test";
import assert from "node:assert/strict";
import {
    renderRichIntroduction,
    escapeHtml,
    sanitizeStyle,
    isValidImageUrl
} from "../fictionlab-ui.js";

const IMAGES = [
    { path: "html-images/abc.webp", url: "https://fictionlab.ai/image-cdn/html-images/abc.webp", kind: "portrait", label: "img", status: "valid" },
    { path: "characters/c1.webp", url: "https://fictionlab.ai/image-cdn/characters/c1.webp", kind: "portrait", label: "portrait", status: "valid" }
];

test("fictionlab.richtext allows safe tags and inline color styles", () => {
    const html = renderRichIntroduction('<p style="color:rgb(92, 196, 230); font-size:99px;">Safe <strong>bold</strong> and <em>italic</em></p>', IMAGES);
    assert.ok(html.includes('color:rgb(92, 196, 230)'), "safe color style preserved");
    assert.ok(html.includes("<strong>bold</strong>"), "strong tag preserved");
    assert.ok(html.includes("<em>italic</em>"), "em tag preserved");
    // Unsafe style declarations are dropped.
    assert.ok(!html.includes("font-size"), "unsafe font-size style stripped");
    assert.ok(!html.includes("99px"), "unsafe style value stripped");
});

test("fictionlab.richtext enforces tag allowlist and strips script/event handlers", () => {
    const html = renderRichIntroduction('<div><script>alert(1)</script><img src=x onerror=alert(2)><iframe src="https://evil.com"></iframe><b>survives</b></div>', IMAGES);
    assert.ok(!html.includes("<script>"), "script tag stripped");
    assert.ok(!html.includes("onerror"), "onerror handler stripped");
    assert.ok(!html.includes("<iframe>"), "iframe tag stripped");
    assert.ok(!html.includes("evil.com"), "evil iframe src stripped");
    assert.ok(html.includes("<b>survives</b>"), "allowed bold tag preserved");
});

test("fictionlab.richtext allows quill alignment and size classes", () => {
    const html = renderRichIntroduction('<p class="ql-align-center ql-size-large">Centered large</p><p class="ql-align-right">Right</p><p class="ql-align-justify">Justified</p><p class="evil-class">Bad class dropped</p>', IMAGES);
    assert.ok(html.includes("ql-align-center"), "ql-align-center allowed");
    assert.ok(html.includes("ql-align-right"), "ql-align-right allowed");
    assert.ok(html.includes("ql-align-justify"), "ql-align-justify allowed");
    assert.ok(html.includes("ql-size-large"), "ql-size-* allowed");
    assert.ok(!html.includes("evil-class"), "non-allowlist class dropped");
});

test("fictionlab.richtext validates image src against CDN and neutralizes unsafe schemes", () => {
    const valid = renderRichIntroduction('<img src="https://fictionlab.ai/image-cdn/html-images/abc.webp" alt="ok">', IMAGES);
    assert.ok(valid.includes('https://fictionlab.ai/image-cdn/html-images/abc.webp'), "valid CDN image rendered");

    const dataUri = renderRichIntroduction('<img src="data:text/html,<script>alert(1)</script>">', IMAGES);
    assert.ok(!dataUri.includes("data:"), "data: scheme image stripped");
    assert.ok(!dataUri.includes("alert"), "data: image content stripped");

    const javascript = renderRichIntroduction('<img src="javascript:alert(1)">', IMAGES);
    assert.ok(!javascript.includes("javascript:"), "javascript: scheme image stripped");

    const blob = renderRichIntroduction('<img src="blob:https://evil.com/x">', IMAGES);
    assert.ok(!blob.includes("blob:"), "blob: scheme image stripped");

    const traversal = renderRichIntroduction('<img src="../../../etc/passwd">', IMAGES);
    assert.ok(!traversal.includes("etc/passwd"), "traversal image stripped");

    // Unknown host stripped.
    const evil = renderRichIntroduction('<img src="https://evil.com/x.png">', IMAGES);
    assert.ok(!evil.includes("evil.com"), "non-CDN host stripped");
});

test("fictionlab.richtext resolves images from the resolvedImages catalogue", () => {
    const html = renderRichIntroduction('<img src="https://fictionlab.ai/image-cdn/characters/c1.webp">', IMAGES);
    assert.ok(html.includes('https://fictionlab.ai/image-cdn/characters/c1.webp'), "catalogue image URL rendered");
});

test("fictionlab.richtext renders spoiler blocks as collapsible details accordions", () => {
    const rich = '<p class="ql-spoiler-true ql-align-center"><img src="https://fictionlab.ai/image-cdn/html-images/abc.webp"/></p><p class="ql-spoiler-true"><strong>Hidden text</strong></p>';
    const html = renderRichIntroduction(rich, IMAGES);
    assert.ok(html.includes('<details class="fictionlab-spoiler">'), "spoiler wrapped in details");
    assert.ok(html.includes('<span class="spoiler-icon">&#x1F441;</span> Spoiler'), "spoiler icon + label");
    assert.ok(html.includes('<span class="spoiler-hint">Click to reveal</span>'), "spoiler hint");
    assert.ok(html.includes('https://fictionlab.ai/image-cdn/html-images/abc.webp'), "spoiler image preserved");
    assert.ok(html.includes("<strong>Hidden text</strong>"), "spoiler inner content preserved");
    // Two spoiler blocks => two details elements.
    assert.equal((html.match(/fictionlab-spoiler/g) || []).length, 2, "two spoiler accordions");
    // Collapsed by default: no `open` attribute emitted.
    assert.ok(!html.includes('<details class="fictionlab-spoiler" open>'), "spoilers collapsed by default");
});

test("fictionlab.richtext replaces [Illustration] placeholders with validated images", () => {
    const rich = '<p>Before <img src="https://fictionlab.ai/image-cdn/html-images/abc.webp"/> after.</p>';
    const html = renderRichIntroduction(rich, IMAGES);
    assert.ok(!html.includes("[Illustration]"), "no literal [Illustration] placeholder");
    assert.ok(html.includes('https://fictionlab.ai/image-cdn/html-images/abc.webp'), "actual image rendered instead");
});

test("fictionlab.richtext strips image when no valid asset exists", () => {
    const html = renderRichIntroduction('<img src="https://evil.com/missing.webp"/>Plain text.', []);
    assert.ok(!html.includes('<img'), "invalid image stripped");
    assert.ok(!html.includes("evil.com"), "unsafe host not reflected");
    assert.ok(html.includes("Plain text."), "surrounding text preserved");
});

test("fictionlab.richtext spoiler detection inspects class tokens, not substrings", () => {
    // Lookalike classes must not open spoiler containers.
    const lookalikes = [
        '<p class="xql-spoiler-true">look-alike prefix</p><p>following content</p>',
        '<p class="ql-spoiler-true-extra">look-alike suffix</p><p>following content</p>',
        '<p class="not-ql-spoiler-true">look-alike middle</p><p>following content</p>'
    ];
    for (const rich of lookalikes) {
        const html = renderRichIntroduction(rich, IMAGES);
        assert.ok(!html.includes('<details class="fictionlab-spoiler">'), `no spoiler container for lookalike: ${rich}`);
        assert.ok(html.includes("following content"), "following content preserved outside any spoiler");
    }
    // A real token still opens a spoiler.
    const real = renderRichIntroduction('<p class="ql-spoiler-true">real spoiler</p><p>after</p>', IMAGES);
    assert.ok(real.includes('<details class="fictionlab-spoiler">'), "genuine spoiler class opens container");
    assert.ok(real.includes("after"), "content after a closed spoiler is preserved");
});

test("fictionlab.richtext void elements never open a spoiler container", () => {
    // An img carrying the spoiler class is just an image; it must not swallow
    // the rest of the document.
    const rich = '<img class="ql-spoiler-true" src="https://fictionlab.ai/image-cdn/html-images/abc.webp"/><p>after the image</p>';
    const html = renderRichIntroduction(rich, IMAGES);
    assert.ok(!html.includes('<details class="fictionlab-spoiler">'), "void img does not open a spoiler");
    assert.ok(html.includes("https://fictionlab.ai/image-cdn/html-images/abc.webp"), "image still rendered");
    assert.ok(html.includes("after the image"), "following content not swallowed");

    const br = renderRichIntroduction('<br class="ql-spoiler-true"/><p>after br</p>', IMAGES);
    assert.ok(!br.includes('<details class="fictionlab-spoiler">'), "void br does not open a spoiler");
    assert.ok(br.includes("after br"), "content after void br preserved");

    const hr = renderRichIntroduction('<hr class="ql-spoiler-true"/><p>after hr</p>', IMAGES);
    assert.ok(!hr.includes('<details class="fictionlab-spoiler">'), "void hr does not open a spoiler");
    assert.ok(hr.includes("after hr"), "content after void hr preserved");
});

test("fictionlab.richtext nested spoilers and malformed markup do not swallow following content", () => {
    const nested = '<div class="ql-spoiler-true">outer <div class="ql-spoiler-true">inner</div> rest of outer</div><p>after nested spoilers</p>';
    const html = renderRichIntroduction(nested, IMAGES);
    assert.equal((html.match(/fictionlab-spoiler/g) || []).length, 2, "two nested spoiler accordions");
    assert.ok(html.includes("rest of outer"), "nested spoiler inner content preserved");
    assert.ok(html.includes("after nested spoilers"), "content after nested spoilers preserved");

    // An unclosed block followed by more content: following content must not be swallowed.
    const unclosed = '<p class="ql-spoiler-true">never closed</p><p>after the unclosed block</p>';
    const uh = renderRichIntroduction(unclosed, IMAGES);
    assert.ok(uh.includes("after the unclosed block"), "content after same-name closer preserved");
});

test("fictionlab.richtext rich-text images are responsive inline images", () => {
    const rich = '<p>First <img src="https://fictionlab.ai/image-cdn/html-images/abc.webp"/> and <img src="https://fictionlab.ai/image-cdn/characters/c1.webp"/> second.</p>';
    const html = renderRichIntroduction(rich, IMAGES);
    assert.equal((html.match(/<img class="fl-image-inline"/g) || []).length, 2, "both images use the inline responsive class");
    assert.ok(html.includes("First"), "surrounding text preserved");
    assert.ok(html.includes("second"), "surrounding text preserved");
});

test("fictionlab.richtext invalid image URLs are not rendered", () => {
    const dataUri = renderRichIntroduction('<img src="data:text/html,<script>alert(1)</script>">', IMAGES);
    assert.ok(!dataUri.includes("<img"), "data: image stripped");
    assert.ok(!dataUri.includes("alert"), "data: image content stripped");

    const evil = renderRichIntroduction('<img src="https://evil.com/x.png">', IMAGES);
    assert.ok(!evil.includes("evil.com"), "non-CDN host image stripped");
    assert.ok(!evil.includes("<img"), "non-CDN img tag not rendered");

    // An arbitrary URL listed in resolvedImages is NOT trusted by catalogue
    // membership alone - it must satisfy the CDN asset policy.
    const catalogueListed = renderRichIntroduction('<img src="https://evil.com/x.png">', [{ url: "https://evil.com/x.png", label: "evil" }]);
    assert.ok(!catalogueListed.includes("<img"), "catalogue-listed untrusted URL is not rendered");
    assert.ok(!catalogueListed.includes("evil.com"), "catalogue-listed untrusted URL not reflected");

    // A CDN URL is rendered whether or not it is in the catalogue passed in.
    const cdn = renderRichIntroduction('<img src="https://fictionlab.ai/image-cdn/html-images/abc.webp">', []);
    assert.ok(cdn.includes("https://fictionlab.ai/image-cdn/html-images/abc.webp"), "CDN image rendered without catalogue entry");
});

// ---------------------------------------------------------------------------

test("fictionlab.helper sanitizeStyle keeps only color declarations", () => {
    assert.equal(sanitizeStyle("color:red; background: url(x); font-size:12px;"), "color:red");
    assert.equal(sanitizeStyle("color:#fff;"), "color:#fff");
    assert.equal(sanitizeStyle("color: #ff0000;"), "color:#ff0000");
});

test("fictionlab.helper isValidImageUrl rejects unsafe schemes", () => {
    assert.equal(isValidImageUrl("https://fictionlab.ai/image-cdn/x.webp"), true);
    assert.equal(isValidImageUrl("data:x"), false);
    assert.equal(isValidImageUrl("blob:https://x"), false);
    assert.equal(isValidImageUrl("javascript:alert(1)"), false);
    assert.equal(isValidImageUrl("https://evil.com/x.png"), false);
    assert.equal(isValidImageUrl(""), false);
});
