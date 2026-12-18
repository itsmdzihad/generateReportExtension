# SCMS Report Generator

A lightweight Chrome extension (Manifest V3) for `https://scms.programming-hero.org/*` and `https://docs.google.com/spreadsheets/*` that:
1. **Phone Number Copy (`01...`):**
   - On SCMS: optionally shows compact **Copy** buttons beside Bangladeshi mobile numbers (off by default, toggleable in the extension popup).
   - On Google Sheets: clicking any cell in the **Mobile** / **Phone** column automatically copies the number starting from `01...` (stripping `+88`, `0088`, `88`, or restoring missing leading `0`) with a toast confirmation.
2. **Calling Campaign Report Generator:**
   - Adds a **Generate Report** button on SCMS and Google Sheets (and inside the extension popup) to select one or more call lists or sheet tabs, aggregate stats from `status`, `outcome/reason`, and `calling date`, and copy the formatted report to your clipboard.
   - Supports **Custom Report Formats**: click **⚙️ Format: Default** in the modal header to copy an AI prompt (for ChatGPT / Gemini), paste or upload a `.txt` / `.md` template, test a sample preview, or switch back to the **Default** format anytime.
   - On Google Sheets, you can enter **My Sheet / Tab Name** (e.g. `Zihad Vai`) in the popup or modal to auto-select your tab, or select multiple tabs to generate a merged report.
3. **Daily Call & Receive Targets + Countdown:**
   - Set **Daily Call Target** and **Daily Receive Target** from the extension popup, the Generate Report modal, or view live progress & remaining calls in the floating HUD on both SCMS and Google Sheets.
4. **Google Sheets Zero-Banner Apps Script (Calling Date + Send Outline):**
   - **Chrome Debugger Auto-Write** can stay **OFF** in the popup so Chrome never displays a debugging banner.
   - Enter your required **Outline Tab** name (e.g. `Need Outline`) in the popup to unlock **Copy Zero-Banner Apps Script (Date + Outline)**, paste it in **Extensions → Apps Script**, deploy as **Web app (Anyone)**, and paste the `/exec` URL into **Outline Apps Script Web App URL**.
   - Single-click any **Email** cell in your tab to pop up **`📩 Send Outline`** above the cell; clicking it invokes the Apps Script Web App directly to append Email, Name, and Phone to the last empty bottom row of your Outline tab.

## Phone Number Examples
- `8801794769981` &rarr; copies `01794769981`
- `+8801794769981` &rarr; copies `01794769981`
- `+88 01794-769981` &rarr; copies `01794769981`
- `01794769981` &rarr; copies `01794769981`

## Campaign Report Generator
- Click **Generate Report** at the bottom-right of SCMS (or open it from the extension popup).
- Pick the **Report Date** (defaults to today) and **Only my calls** filter.
- Select the call lists you called from (or click **Auto-detect called** to scan active lists for calls on that date).
- Optionally edit the **Campaign Header** (remembered for future runs with the same lists).
- Click **Generate & Copy Report** to build the category breakdown, merged summary, call status breakdown, and enrollment interest statistics and copy it to your clipboard.
- Click **⚙️ Format: Default** in the modal header anytime to copy an AI prompt (for ChatGPT / Gemini), paste or upload a `.txt` / `.md` custom report template, test a sample multi-campaign preview, or switch back to the **Default** format.

## How to Install / Reload in Chrome
1. Open `chrome://extensions` in Google Chrome.
2. Turn on **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select the cloned `generateReportExtension` folder (or click the **Reload** icon on the extension card if already loaded).
4. Refresh your `scms.programming-hero.org` tab.
