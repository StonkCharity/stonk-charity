# Stonk Charity: intro video prompt for Gemini (Veo)

Attach `~/Downloads/1aStonkCharityLogo.png` (the white heart on teal) with the prompt.
Same structure as the Montra Charity prompts (`~/montra-charity/brand/`): LOOK, LOGO, SHOT BY SHOT, TEXT RULES, SOUND.
The look follows the site: light background, the logo's deep teal as the one accent.

```
A clean, premium 8-second introduction video for "Stonk Charity", 16:9, 1920x1080, 24 fps. Single continuous shot with a very slow cinematic push-in, no cuts.

LOOK: a bright, airy, very light grey-teal background (#F5F8F8) with a very soft white glow at the center, very soft slow drifting pale teal dust particles and a faint pale grey grid in places. Everything is deep ink (#0F2A30) and soft grey on the light background. The one accent color is a deep teal (#006379), used only for the logo tile, the button, the glowing lines of light and the small success dot. Modern light UI cards: rounded corners, clean white panels (#FFFFFF) with a very soft shadow, thin pale grey-teal borders (#D9E3E4), clean sans-serif text (like Inter or Geist). Calm, warm, smooth, confident. No fast cuts, no flashy effects, no lens flares, no other colors.

LOGO: the attached simple solid white heart on a deep teal (#006379) background. Keep it exactly as given: the same plain white heart shape on the same flat teal, with no outline, no face, no shading and no texture. Do not redraw, restyle, recolor or add effects to it, apart from a soft teal glow behind it.

SHOT BY SHOT:
0 to 1.5 s: the light background. The teal logo with the white heart fades in at the center as a rounded tile with a soft teal glow behind it and gives one slow, gentle heartbeat pulse. Then the words "Stonk Charity" slide in beside it in bold deep ink.
1.5 to 3.5 s: the logo floats up and shrinks. Below it, a white card rises into view with a small teal heart, "$WATER" in bold deep ink, and under it a small grey line "Clean Water Fund". Inside the card one row appears: "Charity share 100%". A dark cursor glides to a wide deep teal button at the bottom of the card that reads "Launch" in white and clicks it. The button gives a soft pulse and a small teal dot blinks once.
3.5 to 6 s: thin glowing deep teal lines of light flow out of the token card across the grid and gather into one small white card beneath it, with a small teal heart and the label "Clean Water Fund". As the light arrives, the card's deep ink dollar amount counts up smoothly from "$0.00" to "$1,837.00" and a small grey word "donated" appears under it.
6 to 8 s: the cards fade back into the particles. End card centered on the light background: the glowing teal logo with the white heart, and under it in deep ink:
"Every token funds a charity."
Smaller soft grey text beneath: "stonkcharity.xyz". Hold still.

TEXT RULES: only the words written above, spelled exactly. No other text, no captions, no watermark, no real charity names or logos, no X logo, no StonkFun logo, no wallet or app logos, no emojis, no hashtags.

SOUND: a soft warm ambient pad, a slow soft heartbeat thump when the heart appears, a clean click when Launch is pressed, a gentle chime as the light reaches the charity card, soft rising tones as the dollar amount counts up, and a calm resolving note on the end card. No voiceover, no vocals.
```

## Tips
- If Gemini garbles the small text, drop the "Charity share 100%" row first, then the "donated" word. Fewer words come out cleaner.
- If the heart comes back changed (outlined, 3D, glossy) or the teal shifts, add "the logo must match the reference image exactly" and take two or three generations. Image-to-video from the logo holds it best.
- If the background comes out dark, add "a light theme: bright background, no black".
- Vertical version: change `16:9, 1920x1080` to `9:16, 1080x1920` and add "stack the token card above the charity card".
- "Clean Water Fund" and "$WATER" are made up on purpose: a real charity's name or logo in the video would read as a partnership we do not have.
- "$1,837.00" matches the preview's sample total; any amount works.
- Keep the contract address out of the video; put it in the tweet.
