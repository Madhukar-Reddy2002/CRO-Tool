# Uplift Lab

A/B test planning and analysis for CRO analysts. Plain HTML, CSS and JavaScript: no build step, no
dependencies, no framework. Calculations run in the browser and the app never uploads what you enter.

## Deploy in two minutes (GitHub Pages)

1. Create a repository and upload every file in this folder to the root (drag and drop works).
2. Settings > Pages > "Deploy from a branch" > `main` / `/ (root)` > Save.
3. Your site is live at `https://<your-username>.github.io/<repo-name>/`.

You can also double-click `index.html` to run it locally. It uses classic `<script>` tags on purpose,
so it works from `file://` as well.

## What is in it

**Test Duration Calculator**
- Days, "plan for N full weeks", total and per-variant sample size.
- Working backwards: the smallest uplift you can detect in a fixed number of days.
- Charts: duration vs effect size, vs confidence level, vs daily traffic.
- Copy the test plan as text.

**Significance Calculator** (conversion rates)
- Pooled two-proportion z-test, one- or two-tailed, selectable target confidence.
- A losing variant is never reported as a winner; two-tailed tests flag significant losers.
- Optional Bonferroni correction when comparing several variants with the control.
- Confidence intervals for the absolute difference, and the exact conversions still needed.
- Bayesian view: chance to beat control, chance to be best, expected loss, credible intervals.
- Sample ratio mismatch check, including custom splits such as 80/20.
- Data-quality warnings, projected business impact (conversions and money), forest plot and posterior curves.

**Revenue & Mean Metrics**
- Welch's t-test for revenue per visitor, order value and similar averages, with intervals and impact.

**Sharing**
- Copy a plain-text summary, download CSV, download any chart as PNG or SVG (ready for decks),
  print or save as PDF, and copy a share link that restores your inputs.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | Page structure, three calculators, GTM/GA snippets |
| `styles.css` | All styling. Colours are CSS variables at the top of the file |
| `stats.js` | All the maths (works in the browser and in Node) |
| `charts.js` | Line, forest and density charts as plain SVG, plus PNG/SVG export |
| `app.js` | Tabs, validation, rendering, exports, share links |
| `logo.svg` | Logo and favicon |
| `stats.test.js` | Unit tests |

## Tests

```bash
node --test
```

Needs Node 18 or newer and nothing else. Reference values for the t-distribution, Welch test, Beta
functions, chi-square and Bayesian probabilities were generated with SciPy.

## Customising

- **Theme:** edit the variables at the top of `styles.css` (`--navy`, `--orange`, chart colours).
  Charts and exported PNG/SVG pick the new colours up automatically.
- **Tracking:** replace the GTM and GA IDs in `index.html`, or delete those two snippets.
- **Element IDs** such as `input-cvr` and `plus-button` are kept stable for tracking. Avoid renaming them.

## Reading results responsibly

Confidence here is `(1 - p) x 100`. It is not the probability that a variant is better; the Bayesian
view answers that. Read results once, at the planned sample size, and check guardrail metrics before shipping.
