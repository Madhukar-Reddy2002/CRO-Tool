/*!
 * Uplift Lab statistics.
 * Pure functions, no DOM, no dependencies.
 * Browser: <script src="stats.js"></script> exposes window.UpliftStats
 * Node:    const S = require('./stats.js')
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.UpliftStats = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var CONFIDENCE_LEVELS = [80, 85, 90, 95, 99];

  // Planning z-scores kept as lookup tables so results match the team's
  // Excel-based duration formula exactly.
  var Z_SCORES = {
    one_tailed: { 80: 0.84, 85: 1.04, 90: 1.28, 95: 1.645, 99: 2.33 },
    two_tailed: { 80: 1.28, 85: 1.44, 90: 1.645, 95: 1.96, 99: 2.58 },
  };
  var POWER_Z_SCORES = { 80: 0.84, 85: 1.04, 90: 1.28, 95: 1.645, 99: 2.33 };

  // Sample-ratio-mismatch alarm threshold.
  var SRM_ALPHA = 0.01;

  var EPS = 1e-9;
  // Math.ceil that ignores floating-point noise (14.000000000000002 -> 14, not 15).
  function ceilSafe(x) {
    return Math.ceil(x - EPS);
  }

  /* ------------------------------------------------------------------ */
  /* Input parsing                                                        */
  /* ------------------------------------------------------------------ */

  /** "350" -> 350; anything else (empty, "1.5", "1e3", "abc") -> NaN */
  function parseWholeNumber(value) {
    var s = String(value == null ? '' : value).trim();
    return /^\d+$/.test(s) ? Number(s) : NaN;
  }

  /** "12.5" -> 12.5; empty or non-numeric -> NaN */
  function parseDecimal(value) {
    var s = String(value == null ? '' : value).trim();
    if (s === '') return NaN;
    var n = Number(s);
    return isFinite(n) ? n : NaN;
  }

  /* ------------------------------------------------------------------ */
  /* Special functions                                                    */
  /* ------------------------------------------------------------------ */

  /** Standard normal CDF (Abramowitz & Stegun 26.2.17, abs. error < 7.5e-8). */
  function normalCDF(x) {
    var t = 1 / (1 + 0.2316419 * Math.abs(x));
    var d = Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI);
    var prob =
      d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
    if (x > 0) prob = 1 - prob;
    return prob;
  }

  /** Inverse standard normal CDF (Acklam's algorithm, rel. error < 1.2e-9). */
  function inverseNormalCDF(p) {
    if (!(p > 0 && p < 1)) throw new RangeError('p must be strictly between 0 and 1');
    var a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
    var b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
    var c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
    var d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
    var pLow = 0.02425;
    var pHigh = 1 - pLow;
    var q, r;
    if (p < pLow) {
      q = Math.sqrt(-2 * Math.log(p));
      return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    }
    if (p <= pHigh) {
      q = p - 0.5;
      r = q * q;
      return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
    }
    q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }

  function lnGamma(z) {
    if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lnGamma(1 - z);
    var g = 7;
    var c = [0.9999999999998099, 676.5203681218851, -1259.1392167224028, 771.3234287776531, -176.6150291621406, 12.507343278686905, -0.13857109526572012, 9.984369578019572e-6, 1.5056327351493116e-7];
    var zz = z - 1;
    var x = c[0];
    for (var i = 1; i < g + 2; i += 1) x += c[i] / (zz + i);
    var t = zz + g + 0.5;
    return 0.5 * Math.log(2 * Math.PI) + (zz + 0.5) * Math.log(t) - t + Math.log(x);
  }

  /** Regularised upper incomplete gamma Q(a, x). */
  function gammaQ(a, x) {
    if (x <= 0) return 1;
    var front = Math.exp(-x + a * Math.log(x) - lnGamma(a));
    var i;
    if (x < a + 1) {
      var term = 1 / a;
      var sum = term;
      var n = a;
      for (i = 0; i < 1000; i += 1) {
        n += 1;
        term *= x / n;
        sum += term;
        if (Math.abs(term) < Math.abs(sum) * 1e-15) break;
      }
      return Math.max(0, 1 - sum * front);
    }
    var tiny = 1e-300;
    var b = x + 1 - a;
    var c = 1 / tiny;
    var d = 1 / b;
    var h = d;
    for (i = 1; i <= 1000; i += 1) {
      var an = -i * (i - a);
      b += 2;
      d = an * d + b;
      if (Math.abs(d) < tiny) d = tiny;
      c = b + an / c;
      if (Math.abs(c) < tiny) c = tiny;
      d = 1 / d;
      var delta = d * c;
      h *= delta;
      if (Math.abs(delta - 1) < 1e-15) break;
    }
    return Math.min(1, front * h);
  }

  function chiSquarePValue(chiSquare, df) {
    return gammaQ(df / 2, chiSquare / 2);
  }

  /** Continued fraction for the incomplete beta function (Numerical Recipes betacf). */
  function betaContinuedFraction(a, b, x) {
    var FPMIN = 1e-300;
    var qab = a + b;
    var qap = a + 1;
    var qam = a - 1;
    var c = 1;
    var d = 1 - (qab * x) / qap;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    d = 1 / d;
    var h = d;
    for (var m = 1; m <= 500; m += 1) {
      var m2 = 2 * m;
      var aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
      d = 1 + aa * d;
      if (Math.abs(d) < FPMIN) d = FPMIN;
      c = 1 + aa / c;
      if (Math.abs(c) < FPMIN) c = FPMIN;
      d = 1 / d;
      h *= d * c;
      aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
      d = 1 + aa * d;
      if (Math.abs(d) < FPMIN) d = FPMIN;
      c = 1 + aa / c;
      if (Math.abs(c) < FPMIN) c = FPMIN;
      d = 1 / d;
      var del = d * c;
      h *= del;
      if (Math.abs(del - 1) < 3e-16) break;
    }
    return h;
  }

  /** Regularised incomplete beta function I_x(a, b). */
  function betaIncomplete(x, a, b) {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    var bt = Math.exp(lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
    if (x < (a + 1) / (a + b + 2)) return (bt * betaContinuedFraction(a, b, x)) / a;
    return 1 - (bt * betaContinuedFraction(b, a, 1 - x)) / b;
  }

  /** Beta probability density, for the posterior chart. */
  function betaPdf(x, a, b) {
    if (x <= 0 || x >= 1) return 0;
    var lnB = lnGamma(a) + lnGamma(b) - lnGamma(a + b);
    return Math.exp((a - 1) * Math.log(x) + (b - 1) * Math.log(1 - x) - lnB);
  }

  /** Student t CDF. */
  function tCDF(t, df) {
    if (!isFinite(t)) return t > 0 ? 1 : 0;
    var x = df / (df + t * t);
    var p = 0.5 * betaIncomplete(x, df / 2, 0.5);
    return t > 0 ? 1 - p : p;
  }

  /** Inverse Student t CDF (bisection; fast enough for a handful of calls). */
  function inverseTCDF(p, df) {
    if (!(p > 0 && p < 1)) throw new RangeError('p must be strictly between 0 and 1');
    if (p === 0.5) return 0;
    if (p < 0.5) return -inverseTCDF(1 - p, df);
    var lo = 0;
    var hi = 1;
    while (tCDF(hi, df) < p && hi < 1e8) hi *= 2;
    for (var i = 0; i < 200; i += 1) {
      var mid = (lo + hi) / 2;
      if (tCDF(mid, df) < p) lo = mid;
      else hi = mid;
      if (hi - lo < 1e-12 * Math.max(1, hi)) break;
    }
    return (lo + hi) / 2;
  }

  /* ------------------------------------------------------------------ */
  /* Sample ratio mismatch                                                */
  /* ------------------------------------------------------------------ */

  /**
   * Are the visitor counts consistent with the intended traffic split?
   * `shares` are optional positive weights (e.g. [50, 50] or [80, 20]); default is an even split.
   * Returns null when it cannot be computed.
   */
  function sampleRatioCheck(visitorCounts, shares) {
    if (!Array.isArray(visitorCounts) || visitorCounts.length < 2 || visitorCounts.some(function (v) { return !isFinite(v) || v < 0; })) return null;
    var total = visitorCounts.reduce(function (s, v) { return s + v; }, 0);
    if (total <= 0) return null;
    var weights = Array.isArray(shares) && shares.length === visitorCounts.length ? shares : visitorCounts.map(function () { return 1; });
    if (weights.some(function (w) { return !isFinite(w) || w <= 0; })) return null;
    var wsum = weights.reduce(function (s, w) { return s + w; }, 0);
    var chiSquare = 0;
    for (var i = 0; i < visitorCounts.length; i += 1) {
      var expected = (total * weights[i]) / wsum;
      chiSquare += Math.pow(visitorCounts[i] - expected, 2) / expected;
    }
    var df = visitorCounts.length - 1;
    var pValue = chiSquarePValue(chiSquare, df);
    return { chiSquare: chiSquare, df: df, pValue: pValue, hasMismatch: pValue < SRM_ALPHA };
  }

  /* ------------------------------------------------------------------ */
  /* Planning: duration and minimum detectable effect                     */
  /* ------------------------------------------------------------------ */

  /**
   * Days = Variants x 2(Za+Zb)^2 x (sqrt(CR(1-CR)) / (CR x Uplift))^2 / DailyVisitors
   * `conversionRate` and `expectedUplift` are percentages (15 = 15%).
   */
  function durationParts(p) {
    var zAlpha = Z_SCORES[p.testType][p.confidenceLevel];
    var zBeta = POWER_Z_SCORES[p.power];
    var confidenceConstant = 2 * Math.pow(zAlpha + zBeta, 2);
    var cr = p.conversionRate / 100;
    var uplift = p.expectedUplift / 100;
    var totalSample = p.numVariants * confidenceConstant * Math.pow(Math.sqrt(cr * (1 - cr)) / (cr * uplift), 2);
    return { zAlpha: zAlpha, zBeta: zBeta, confidenceConstant: confidenceConstant, totalSample: totalSample, days: totalSample / p.dailyVisitors };
  }

  function withOverrides(params, overrides) {
    var out = {};
    var k;
    for (k in params) out[k] = params[k];
    for (k in overrides) out[k] = overrides[k];
    return out;
  }

  function calculateTestDuration(params) {
    var parts = durationParts(params);
    var samplesNeeded = ceilSafe(parts.totalSample);

    // Duration vs uplift chart: standard levels plus the user's own value.
    // Levels that would push the variant past 100% conversion are skipped.
    var levels = [5, 8, 10, 12.5, 15, 20, 25];
    if (levels.indexOf(params.expectedUplift) === -1) levels.push(params.expectedUplift);
    levels.sort(function (a, b) { return a - b; });
    var chartData = levels
      .filter(function (u) { return params.conversionRate * (1 + u / 100) < 100; })
      .map(function (u) {
        return {
          uplift: u,
          label: u + '%',
          days: ceilSafe(durationParts(withOverrides(params, { expectedUplift: u })).days),
          isCurrent: u === params.expectedUplift,
        };
      });

    return {
      confidenceConstant: parts.confidenceConstant,
      zAlpha: parts.zAlpha,
      zBeta: parts.zBeta,
      duration: ceilSafe(parts.days),
      fullWeeks: Math.max(1, ceilSafe(parts.days / 7)),
      samplesNeeded: samplesNeeded,
      samplesPerVariant: ceilSafe(samplesNeeded / params.numVariants),
      chartData: chartData,
    };
  }

  /** Duration at every supported confidence level. */
  function durationByConfidence(params) {
    return CONFIDENCE_LEVELS.map(function (level) {
      return {
        level: level,
        label: level + '%',
        days: ceilSafe(durationParts(withOverrides(params, { confidenceLevel: level })).days),
        isCurrent: level === params.confidenceLevel,
      };
    });
  }

  /**
   * "What if we had more (or less) traffic?" Duration at multiples of the current daily visitors.
   * Returns [{ multiplier, dailyVisitors, days, isCurrent }].
   */
  function durationByTraffic(params, multipliers) {
    var totalSample = durationParts(params).totalSample;
    return (multipliers || [0.5, 0.75, 1, 1.5, 2, 3]).map(function (m) {
      var daily = params.dailyVisitors * m;
      return { multiplier: m, dailyVisitors: daily, days: ceilSafe(totalSample / daily), isCurrent: m === 1 };
    });
  }

  /**
   * Working backwards: the smallest relative uplift detectable in a fixed number of days.
   * Closed-form inverse of the duration formula.
   */
  function mdeForDuration(p) {
    var zAlpha = Z_SCORES[p.testType][p.confidenceLevel];
    var zBeta = POWER_Z_SCORES[p.power];
    var c = 2 * Math.pow(zAlpha + zBeta, 2);
    var cr = p.conversionRate / 100;
    var totalSample = p.dailyVisitors * p.days;
    var uplift = Math.sqrt((p.numVariants * c * (1 - cr)) / (cr * totalSample));
    var targetRate = cr * (1 + uplift);
    return {
      upliftPct: uplift * 100,
      absolutePP: cr * uplift * 100,
      targetRatePct: targetRate * 100,
      feasible: targetRate < 1,
      totalSample: totalSample,
      perVariant: totalSample / p.numVariants,
    };
  }

  function validateDurationInputs(p) {
    var errors = [];
    if (!isFinite(p.dailyVisitors) || p.dailyVisitors < 1) errors.push('Daily visitors must be a number of at least 1.');
    var crOk = isFinite(p.conversionRate) && p.conversionRate > 0 && p.conversionRate < 100;
    if (!crOk) errors.push('Baseline conversion rate must be greater than 0% and less than 100%.');
    if (!isFinite(p.expectedUplift) || p.expectedUplift <= 0) {
      errors.push('Minimum detectable effect must be greater than 0%.');
    } else if (crOk && p.conversionRate * (1 + p.expectedUplift / 100) >= 100) {
      errors.push('A ' + p.expectedUplift + '% uplift on a ' + p.conversionRate + '% baseline would exceed 100% conversion. Lower the expected uplift.');
    }
    if (!Number.isInteger(p.numVariants) || p.numVariants < 2 || p.numVariants > 5) {
      errors.push('Number of variants (including control) must be between 2 and 5.');
    }
    return errors;
  }

  /* ------------------------------------------------------------------ */
  /* Conversion-rate significance (pooled two-proportion z-test)          */
  /* ------------------------------------------------------------------ */

  /**
   * - The z-statistic is SIGNED: a variant worse than control is never reported as an improvement.
   * - one_tailed tests "B is better than A"; two_tailed tests "B differs from A" (winner or loser).
   * - `comparisons` > 1 applies a Bonferroni correction (adjusted p = p x comparisons).
   * - `confidence` = (1 - adjusted p) x 100. It is NOT the probability that B is best.
   */
  function calculateSignificance(o) {
    var testType = o.testType || 'one_tailed';
    var confidenceLevel = o.confidenceLevel == null ? 95 : o.confidenceLevel;
    var comparisons = o.comparisons || 1;
    var pA = o.convA / o.nA;
    var pB = o.convB / o.nB;
    var pPool = (o.convA + o.convB) / (o.nA + o.nB);
    var se = Math.sqrt(pPool * (1 - pPool) * (1 / o.nA + 1 / o.nB));
    var z = se === 0 ? 0 : (pB - pA) / se; // se === 0 when both groups are at 0% or 100%
    var pValue = testType === 'one_tailed' ? normalCDF(-z) : 2 * normalCDF(-Math.abs(z));
    var adjustedPValue = Math.min(1, pValue * comparisons);
    var alpha = (100 - confidenceLevel) / 100;
    var meetsThreshold = adjustedPValue <= alpha;
    var isWinner = meetsThreshold && z > 0;
    var isLoser = meetsThreshold && z < 0 && testType === 'two_tailed';

    // Two-sided CI for the absolute difference, at the same (Bonferroni-adjusted) level.
    var seDiff = Math.sqrt((pA * (1 - pA)) / o.nA + (pB * (1 - pB)) / o.nB);
    var zCI = inverseNormalCDF(1 - alpha / comparisons / 2);
    var diff = (pB - pA) * 100;

    return {
      controlRate: pA * 100,
      variantRate: pB * 100,
      uplift: pA === 0 ? null : ((pB - pA) / pA) * 100,
      difference: diff,
      z: z,
      pValue: pValue,
      adjustedPValue: adjustedPValue,
      confidence: (1 - adjustedPValue) * 100,
      isSignificant: isWinner || isLoser,
      isWinner: isWinner,
      isLoser: isLoser,
      ci: { lower: diff - zCI * seDiff * 100, upper: diff + zCI * seDiff * 100 },
    };
  }

  /**
   * Fewest variant conversions (at the variant's current visitor count) that would be a
   * significant improvement under the given settings; null if even 100% would not be enough.
   */
  function requiredConversions(o) {
    function meets(c) {
      return calculateSignificance({ convA: o.convA, nA: o.nA, convB: c, nB: o.nB, testType: o.testType, confidenceLevel: o.confidenceLevel, comparisons: o.comparisons }).isWinner;
    }
    if (!meets(o.nB)) return null;
    var lo = 0;
    var hi = o.nB;
    while (lo < hi) {
      var mid = Math.floor((lo + hi) / 2);
      if (meets(mid)) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  }

  /** Chance of at least one false positive across `comparisons` uncorrected tests. */
  function familyWiseErrorRate(confidenceLevel, comparisons) {
    var alpha = (100 - confidenceLevel) / 100;
    return 1 - Math.pow(1 - alpha, comparisons);
  }

  /** groups: [{ label, visitors, conversions }] (already parsed). Returns readable problems. */
  function validateTestData(groups) {
    var errors = [];
    groups.forEach(function (g) {
      if (!Number.isInteger(g.visitors) || g.visitors < 1) errors.push(g.label + ': visitors must be a whole number of at least 1.');
      if (!Number.isInteger(g.conversions) || g.conversions < 0) errors.push(g.label + ': conversions must be a whole number of 0 or more.');
      else if (Number.isInteger(g.visitors) && g.conversions > g.visitors) errors.push(g.label + ': conversions cannot be higher than visitors.');
    });
    return errors;
  }

  /* ------------------------------------------------------------------ */
  /* Bayesian view (Beta-Binomial, Monte Carlo with a fixed seed)         */
  /* ------------------------------------------------------------------ */

  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function makeNormal(rand) {
    var spare = null;
    return function () {
      if (spare !== null) {
        var s = spare;
        spare = null;
        return s;
      }
      var u = 0;
      while (u === 0) u = rand();
      var v = rand();
      var mag = Math.sqrt(-2 * Math.log(u));
      spare = mag * Math.sin(2 * Math.PI * v);
      return mag * Math.cos(2 * Math.PI * v);
    };
  }

  /** Marsaglia-Tsang gamma sampler. */
  function gammaSample(shape, rand, randn) {
    if (shape < 1) return gammaSample(shape + 1, rand, randn) * Math.pow(rand(), 1 / shape);
    var d = shape - 1 / 3;
    var c = 1 / Math.sqrt(9 * d);
    for (;;) {
      var x, v;
      do {
        x = randn();
        v = 1 + c * x;
      } while (v <= 0);
      v = v * v * v;
      var u = rand();
      if (u < 1 - 0.0331 * x * x * x * x) return d * v;
      if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
    }
  }

  function betaSample(a, b, rand, randn) {
    var x = gammaSample(a, rand, randn);
    var y = gammaSample(b, rand, randn);
    return x / (x + y);
  }

  function quantileSorted(sorted, q) {
    var pos = (sorted.length - 1) * q;
    var base = Math.floor(pos);
    var rest = pos - base;
    return sorted[base + 1] !== undefined ? sorted[base] + rest * (sorted[base + 1] - sorted[base]) : sorted[base];
  }

  /**
   * groups: [{ visitors, conversions }]; index 0 is the control.
   * Uniform Beta(1,1) prior by default. The seed is fixed so the same data always gives the same numbers.
   */
  function bayesianCompare(groups, opts) {
    opts = opts || {};
    var samples = opts.samples || 40000;
    var priorA = opts.priorAlpha == null ? 1 : opts.priorAlpha;
    var priorB = opts.priorBeta == null ? 1 : opts.priorBeta;
    var rand = mulberry32(opts.seed == null ? 20240229 : opts.seed);
    var randn = makeNormal(rand);
    var i, k;

    var params = groups.map(function (g) {
      return { a: priorA + g.conversions, b: priorB + g.visitors - g.conversions };
    });
    var draws = params.map(function (p) {
      var arr = new Float64Array(samples);
      for (var n = 0; n < samples; n += 1) arr[n] = betaSample(p.a, p.b, rand, randn);
      return arr;
    });

    var bestCounts = groups.map(function () { return 0; });
    for (i = 0; i < samples; i += 1) {
      var bestIndex = 0;
      var bestValue = draws[0][i];
      for (k = 1; k < groups.length; k += 1) {
        if (draws[k][i] > bestValue) {
          bestValue = draws[k][i];
          bestIndex = k;
        }
      }
      bestCounts[bestIndex] += 1;
    }

    return groups.map(function (g, idx) {
      var p = params[idx];
      var sorted = Float64Array.from(draws[idx]).sort();
      var out = {
        rate: (p.a / (p.a + p.b)) * 100,
        rateCI: [quantileSorted(sorted, 0.025) * 100, quantileSorted(sorted, 0.975) * 100],
        probBest: bestCounts[idx] / samples,
        alpha: p.a,
        beta: p.b,
      };
      if (idx > 0) {
        var beats = 0;
        var loss = 0;
        var uplifts = new Float64Array(samples);
        for (i = 0; i < samples; i += 1) {
          var dA = draws[0][i];
          var dB = draws[idx][i];
          if (dB > dA) beats += 1;
          else loss += dA - dB;
          uplifts[i] = (dB - dA) / dA;
        }
        uplifts.sort();
        out.probBeatControl = beats / samples;
        out.expectedLossPP = (loss / samples) * 100;
        out.medianUpliftPct = quantileSorted(uplifts, 0.5) * 100;
        out.upliftCI = [quantileSorted(uplifts, 0.025) * 100, quantileSorted(uplifts, 0.975) * 100];
      }
      return out;
    });
  }

  /* ------------------------------------------------------------------ */
  /* Mean metrics (revenue per visitor, AOV): Welch's t-test              */
  /* ------------------------------------------------------------------ */

  function welchTest(o) {
    var testType = o.testType || 'one_tailed';
    var confidenceLevel = o.confidenceLevel == null ? 95 : o.confidenceLevel;
    var comparisons = o.comparisons || 1;
    var vA = (o.sdA * o.sdA) / o.nA;
    var vB = (o.sdB * o.sdB) / o.nB;
    var se = Math.sqrt(vA + vB);
    var diff = o.meanB - o.meanA;
    var t = se === 0 ? 0 : diff / se;
    var df = se === 0 ? o.nA + o.nB - 2 : Math.pow(vA + vB, 2) / ((vA * vA) / (o.nA - 1) + (vB * vB) / (o.nB - 1));
    var pValue = testType === 'one_tailed' ? tCDF(-t, df) : 2 * tCDF(-Math.abs(t), df);
    var adjustedPValue = Math.min(1, pValue * comparisons);
    var alpha = (100 - confidenceLevel) / 100;
    var meetsThreshold = adjustedPValue <= alpha;
    var isWinner = meetsThreshold && t > 0;
    var isLoser = meetsThreshold && t < 0 && testType === 'two_tailed';
    var tCrit = inverseTCDF(1 - alpha / comparisons / 2, df);
    return {
      difference: diff,
      uplift: o.meanA === 0 ? null : (diff / Math.abs(o.meanA)) * 100,
      t: t,
      df: df,
      se: se,
      pValue: pValue,
      adjustedPValue: adjustedPValue,
      confidence: (1 - adjustedPValue) * 100,
      isSignificant: isWinner || isLoser,
      isWinner: isWinner,
      isLoser: isLoser,
      ci: { lower: diff - tCrit * se, upper: diff + tCrit * se },
    };
  }

  /** groups: [{ label, n, mean, sd }] (already parsed). */
  function validateMeanData(groups) {
    var errors = [];
    groups.forEach(function (g) {
      if (!Number.isInteger(g.n) || g.n < 2) errors.push(g.label + ': sample size must be a whole number of at least 2.');
      if (!isFinite(g.mean)) errors.push(g.label + ': enter the average (mean) value.');
      if (!isFinite(g.sd) || g.sd < 0) errors.push(g.label + ': standard deviation must be 0 or more.');
    });
    return errors;
  }

  /* ------------------------------------------------------------------ */
  /* Business impact                                                      */
  /* ------------------------------------------------------------------ */

  /**
   * Scales a per-visitor effect to a traffic volume over a horizon.
   * estimate/lower/upper are per-visitor effects (e.g. 0.0054 extra conversions per visitor, or
   * +0.95 revenue per visitor); `multiplier` converts them (e.g. value per conversion).
   */
  function projectImpact(o) {
    var scale = o.visitorsPerMonth * o.months * (o.multiplier == null ? 1 : o.multiplier);
    return { low: o.lower * scale, expected: o.estimate * scale, high: o.upper * scale };
  }

  return {
    CONFIDENCE_LEVELS: CONFIDENCE_LEVELS,
    Z_SCORES: Z_SCORES,
    POWER_Z_SCORES: POWER_Z_SCORES,
    SRM_ALPHA: SRM_ALPHA,
    parseWholeNumber: parseWholeNumber,
    parseDecimal: parseDecimal,
    normalCDF: normalCDF,
    inverseNormalCDF: inverseNormalCDF,
    chiSquarePValue: chiSquarePValue,
    betaIncomplete: betaIncomplete,
    betaPdf: betaPdf,
    tCDF: tCDF,
    inverseTCDF: inverseTCDF,
    sampleRatioCheck: sampleRatioCheck,
    calculateTestDuration: calculateTestDuration,
    durationByConfidence: durationByConfidence,
    durationByTraffic: durationByTraffic,
    mdeForDuration: mdeForDuration,
    validateDurationInputs: validateDurationInputs,
    calculateSignificance: calculateSignificance,
    requiredConversions: requiredConversions,
    familyWiseErrorRate: familyWiseErrorRate,
    validateTestData: validateTestData,
    bayesianCompare: bayesianCompare,
    welchTest: welchTest,
    validateMeanData: validateMeanData,
    projectImpact: projectImpact,
  };
});
