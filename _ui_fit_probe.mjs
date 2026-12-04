import fs from "fs";

const html = fs.readFileSync(new URL("./index.html", import.meta.url), "utf8");
const checks = {
  hasToggle: /right-pane-mode-toggle/.test(html),
  applyAuto: /filled > 0\) setRightPaneMode\("manual"\)/.test(html),
  preview: /tablet-preview-mode/.test(html),
  build: /20261204-v111-right-pane-mode/.test(html),
  fileInputsAlways: (html.match(/id="paper-scan-input"/g) || []).length === 1
    && (html.match(/id="paper-scan-scanner-input"/g) || []).length === 1,
};

// TE10 frame 1280x800: header + toggle + issue + footer reserved → body for numpad
const H = 800;
const header = 56;
const previewBanner = 36; // when preview on
const pad = 24;
const toggle = 48;
const issue = 52;
const footer = 96;
const bodyAvail = H - header - pad - toggle - issue - footer;
const bodyAvailWithBanner = bodyAvail - previewBanner;
const numpadNeed = 4 * 54; // 4 rows approx

const report = {
  ...checks,
  te10: {
    css: "1280x800",
    bodyAvailPx: bodyAvail,
    bodyAvailWithBannerPx: bodyAvailWithBanner,
    numpadApproxNeedPx: numpadNeed,
    tenkeyFitsManual: bodyAvail >= numpadNeed,
    tenkeyFitsManualWithBanner: bodyAvailWithBanner >= numpadNeed,
  },
  pcNormal: {
    layoutMaxW: 1280,
    note: "PCも max-width 1280 でタブレット横向きと同じ構成",
  },
};
console.log(JSON.stringify(report, null, 2));
if (!checks.hasToggle || !checks.applyAuto || !checks.preview || !checks.build) process.exit(1);
if (!report.te10.tenkeyFitsManual) process.exit(2);
