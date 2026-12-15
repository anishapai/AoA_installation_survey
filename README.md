# Audience survey: "Be our audience eyes"

A mobile-first survey that runs on **GitHub Pages**. Answers go to a **private Google Sheet**,
and photos and voice notes go to a **private Google Drive folder**. Only you can see either.
The page itself holds no data.

```
index.html, styles.css, app.js   the survey (GitHub Pages)
config.js                        where you paste your endpoint URL
apps-script/Code.gs              the backend (Google Apps Script, attached to your Sheet)
```

## 1. Create the private results Sheet (5 min)

1. Go to <https://sheets.new> and name the Sheet, e.g. *Audience survey results*.
2. **Extensions → Apps Script**. Delete what is there, and paste in all of `apps-script/Code.gs`. Save.
3. **Deploy → New deployment**. Click the gear icon and choose **Web app**:
   - *Execute as*: **Me**
   - *Who has access*: **Anyone**. This only lets people *send* answers. Nobody can read the Sheet through it.
4. Click **Deploy** and approve the permissions. Google warns that the app is unverified, because it's your own script: choose *Advanced → Go to … (unsafe)*.
5. Copy the **Web app URL** (it ends in `/exec`).

## 2. Connect the survey

Paste the URL into `config.js`:

```js
window.SURVEY_CONFIG = { endpoint: "https://script.google.com/macros/s/XXXX/exec" };
```

Until you do this, the page runs in **demo mode**: it shows a small banner, and nothing is saved.

## 3. Publish on GitHub Pages

1. Create a GitHub repository and upload these files to it (`index.html` must be in the top folder).
2. **Settings → Pages → Build and deployment → Deploy from a branch → `main` / root**.
3. After a minute, the survey is live at `https://<your-username>.github.io/<repo>/`. Make your QR code from that URL.

The repository can be public. It contains only the form and the endpoint URL, and that URL can only add answers, never read them.

## 4. Test before the show

Submit one response from your phone. Within a few seconds, a `Responses` tab appears in the Sheet with one row.
If you attached a photo or voice note, a Drive folder called *Survey uploads (private)* appears too, and the Sheet links to the files.

## What gets stored

One row per person. Columns appear in survey order:

| Column(s) | Meaning |
|---|---|
| `response_id`, `submitted_at`, `duration_seconds`, `received_at` | Bookkeeping |
| `attended`, `wristband_number`, `wristband_photo` | Arrival (photo = Drive link) |
| `q1_enjoy`, `q2_meaningful`, `q3_abstract`, `q6_anticipate` | 1–7 (blank = skipped), plus optional `_note` text |
| `q5_body_head_neck` … `q5_body_feet_ankles` | 0–5 activation per body region (0 = not marked) |
| `q11_mood_now_valence` / `_arousal` | −100 (unpleasant / deactivated) to +100 (pleasant / activated), plus the nearest mood word |
| `q12_mood_before_…` | Same, for before the performance |
| `inst_enjoy`, `inst_helped_understand` | 0 (No) to 100 (Yes) |
| `…_voice` (e.g. `q8_about_voice`, `inst_impact_voice`) | Drive link to the voice note recorded for that question, next to its typed answer |
| Multi-select answers | Joined with ` \| ` |

Answers to questions that end up hidden are cleared before sending. For example, if someone says they did not attend the installation, the installation questions are left blank.

## Changing the deployed script

If you edit `Code.gs` later, use **Deploy → Manage deployments → Edit (pencil) → Version: New version**.
That keeps the same URL. Choosing *New deployment* instead would give you a new URL to paste into `config.js`.

## Notes

- People's progress is kept on their phone if they reload the page. It is cleared once they submit.
- Voice notes need microphone permission. On HTTPS (GitHub Pages) this works in current Safari and Chrome.
- Spam protection: a hidden honeypot field, and duplicate submissions are ignored using `response_id`.
