# SCMS Report Generator

A lightweight Chrome extension (Manifest V3) for `https://scms.programming-hero.org/*` that:
1. Adds a compact **Copy** button beside Bangladeshi mobile numbers and copies them starting from `01...` (stripping `+88`, `0088`, or `88`).
2. Adds a **Generate Report** button on SCMS (and inside the extension popup) to select one or more call lists/campaigns, aggregate your calling stats for any date, and copy the formatted **Calling Campaign Report** directly to your clipboard.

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
