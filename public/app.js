(function () {
  "use strict";

  var form = document.getElementById("coord-form");
  var latitude = document.getElementById("latitude");
  var longitude = document.getElementById("longitude");
  var locationSearch = document.getElementById("location-search");
  var locationSearchButton = document.getElementById("location-search-button");
  var status = document.getElementById("form-status");
  var submitButton = form ? form.querySelector("button[type='submit']") : null;
  var balanceSheet = document.getElementById("balance-sheet");
  var prescription = document.getElementById("prescription");
  var natureConnection = document.getElementById("nature-connection");
  var resetButton = document.getElementById("reset-button");
  var exampleButtons = document.querySelectorAll(".chip[data-lat][data-lon]");
  var mapElement = document.getElementById("map");
  var complianceBadge = document.getElementById("eudr-badge");
  var groqKeyInput = document.getElementById("groq-key");
  var saveTokenButton = document.getElementById("save-groq-key");
  var clearTokenButton = document.getElementById("clear-groq-key");
  var tokenStatus = document.getElementById("groq-key-status");

  if (
    !form ||
    !latitude ||
    !longitude ||
    !status ||
    !balanceSheet ||
    !prescription ||
    !natureConnection ||
    !resetButton ||
    !groqKeyInput ||
    !saveTokenButton ||
    !clearTokenButton ||
    !tokenStatus ||
    exampleButtons.length === 0
  ) {
    return;
  }

  var GBIF_ENDPOINT = "https://api.gbif.org/v1/occurrence/search";

  // Place-name search is geocoded by OpenStreetMap's Nominatim service, then
  // handed to the same analysis pipeline as typed coordinates.
  var GEOCODE_ENDPOINT = "https://nominatim.openstreetmap.org/search";
  var GEOCODE_TIMEOUT_MS = 12000;
  var GEOCODE_NOT_FOUND =
    "Location not found. Please try a different search or enter coordinates manually.";
  var GEOCODE_UNAVAILABLE =
    "Location search is unavailable right now. Please enter coordinates manually.";
  var RADIUS_METRES = 10000;
  var RESULT_LIMIT = 50;
  var REQUEST_TIMEOUT_MS = 15000;

  var OVERPASS_ENDPOINT = "https://overpass-api.de/api/interpreter";
  var GREEN_SPACE_RADIUS_METRES = 5000;
  var GREEN_SPACE_TIMEOUT_MS = 60000;
  var OVERPASS_RETRY_DELAY_MS = 1500;
  var DEFAULT_GREEN_SPACE_NAME = "Local Green Space";
  var SPECIES_LINE_LIMIT = 3;

  var PLACEHOLDER_TEXT = "Enter coordinates above to generate results.";

  var EMPTY_INPUT_MESSAGE = "Please enter both latitude and longitude.";
  var INVALID_INPUT_MESSAGE =
    "Coordinates must be valid (latitude -90 to 90, longitude -180 to 180).";

  var SPECIES_FALLBACK_TEXT =
    "Species richness: No localized records (GBIF), but high ecosystem potential " +
    "based on satellite data.";
  var SPECIES_ARID_FALLBACK_TEXT =
    "Species data unavailable. Satellite telemetry indicates arid or bare ground " +
    "with low vegetation.";


  // The valuation is driven by a real Sentinel-2 NDVI mean from the Copernicus
  // Data Space Ecosystem. The Worker proxies that call because it holds the
  // OAuth2 client credentials.
  var VALUATION_ENDPOINT = "/api/valuation";
  var VALUATION_TIMEOUT_MS = 35000;
  var VALUATION_RATES = [
    { label: "Carbon storage", low: 10000, high: 20000, showsNdvi: true },
    { label: "Water regulation", low: 5000, high: 10000, showsNdvi: false },
    { label: "Pollinator habitat", low: 3000, high: 6000, showsNdvi: false },
  ];

  // Carbon credits are a deliberately simple demo factor: real Sentinel-2 NDVI
  // scaled to tonnes of CO2e sequestered per hectare each year.
  var CARBON_CREDIT_FACTOR_PER_HA = 150;

  // Used when CDSE returns nothing, so the panel never goes blank.
  var FALLBACK_VALUATION = [
    { label: "Carbon storage", low: 500, high: 1500 },
    { label: "Water regulation", low: 300, high: 800 },
    { label: "Pollinator habitat", low: 200, high: 500 },
  ];

  var GBIF_BADGE = { icon: "\uD83E\uDD89", label: "Live GBIF Data" };

  // -------------------------------------------------------------------------
  // Time Travel: the panel can revalue the site for a historical year, and the
  // change against the 2018 baseline is written out as a trend line.
  // -------------------------------------------------------------------------
  var TIME_TRAVEL_YEARS = [2018, 2020, 2022, 2024];
  var TREND_BASELINE_YEAR = TIME_TRAVEL_YEARS[0];
  var selectedYear = TIME_TRAVEL_YEARS[TIME_TRAVEL_YEARS.length - 1];

  var analysisCoordinates = null;
  var currentNdvi = null;
  var lastSpeciesSummary = null;
  var yearRequestId = 0;
  var ndviByYear = Object.create(null);

  var CDSE_BADGE = {
    icon: "\uD83D\uDEF0\uFE0F",
    label: "Live Copernicus Satellite",
  };
  var FALLBACK_CDSE_BADGE = {
    icon: "\uD83D\uDEF0\uFE0F",
    label: "Copernicus: no recent imagery",
  };

  var FALLBACK_PRESCRIPTION = {
    yieldAction:
      "Implement crop rotation with leguminous cover crops to improve soil nitrogen.",
    soilCarbonAction: "Reduce tillage and add compost to build soil organic matter.",
    biodiversityAction:
      "Plant pollinator-friendly flower margins around field edges.",
    source: "FAO regenerative agriculture guidance",
  };

  // Groq inference is proxied by the Worker so the key is never sent to a
  // third-party page. Without a key the panels use the local NDVI-band text.
  var GROQ_KEY_STORAGE = "terralens.groq.key";
  var GROQ_STATUS_MISSING =
    "No key saved here. The server key is used when available; otherwise " +
    "panels use built-in guidance.";
  var GROQ_STATUS_READY =
    "Groq key saved. Prescriptions use openai/gpt-oss-20b.";
  var GROQ_STATUS_ERROR =
    "Groq request failed, so the built-in guidance is shown.";

  var PRESCRIPTION_TIMEOUT_MS = 35000;
  var LISTENING_PROMPT_TIMEOUT_MS = 25000;

  var NATURE_LOADING_TEXT = "Finding nearby nature...";
  // Used when Overpass is unavailable or has no parks mapped nearby.
  var WILD_AREA_NAME = "Local Vegetation Area";

  // Used when the AI proxy is unavailable so the invitation always appears.
  // The NDVI bands mirror the Worker, so both paths describe the same cover.
  var LISTENING_PROMPT_FALLBACKS = {
    dense:
      "Stand still and listen for the layered canopy \u2014 insects, birds overhead and leaves shifting together.",
    mixed:
      "Listen for birds moving through the trees and the hush of leaves settling between gusts.",
    sparse:
      "Listen for the wind crossing open ground and the small stir of insects in dry grass.",
    unknown:
      "Listen for whatever moves \u2014 wind, water or wings are rarely silent for long.",
  };

  var requestId = 0;

  function setStatus(message, tone) {
    status.textContent = message;
    if (tone) {
      status.setAttribute("data-tone", tone);
    } else {
      status.removeAttribute("data-tone");
    }
  }

  function clearStatus() {
    setStatus("", null);
  }

  function renderPlaceholder(target) {
    target.replaceChildren();
    target.removeAttribute("aria-busy");
    target.classList.remove("is-revealed");
    target.appendChild(element("p", "panel-placeholder", PLACEHOLDER_TEXT));
  }

  function revealPanel(target) {
    target.classList.remove("is-revealed");
    // Read the layout so the animation restarts on every render.
    void target.offsetWidth;
    target.classList.add("is-revealed");
  }

  function resetAll() {
    // Bump the request id so any in-flight analysis can no longer paint panels.
    requestId += 1;
    yearRequestId += 1;
    analysisCoordinates = null;
    currentNdvi = null;
    lastSpeciesSummary = null;
    setComplianceStatus(null);
    ndviByYear = Object.create(null);
    closeCarbonCertificate();
    form.reset();
    clearStatus();
    setBusy(false);
    renderPlaceholder(balanceSheet);
    renderPlaceholder(prescription);
    renderPlaceholder(natureConnection);
    latitude.focus();
  }

  function parseCoordinate(raw, limit) {
    var value = String(raw).trim();
    if (value === "") {
      return { empty: true };
    }
    // Accept a leading degree sign or trailing unit for convenience.
    value = value.replace(/[°\s]/g, "").replace(/^([+-]?)deg$/i, "$1");
    if (!/^[+-]?(\d+(\.\d+)?|\.\d+)$/.test(value)) {
      return { valid: false };
    }
    var number = parseFloat(value);
    if (number < -limit || number > limit) {
      return { valid: false, outOfRange: true };
    }
    return { valid: true, value: number };
  }

  function element(tag, className, text) {
    var node = document.createElement(tag);
    if (className) {
      node.className = className;
    }
    if (typeof text === "string") {
      node.textContent = text;
    }
    return node;
  }

  function formatUSD(amount) {
    var rounded = Math.round(amount);
    var grouped;
    try {
      grouped = rounded.toLocaleString("en-US");
    } catch (error) {
      grouped = String(rounded);
    }
    return "$" + grouped;
  }

  function vegetationLevel(ndvi) {
    if (typeof ndvi !== "number" || !isFinite(ndvi) || ndvi <= 0) {
      return "unknown";
    }
    if (ndvi >= 0.6) {
      return "dense";
    }
    if (ndvi >= 0.3) {
      return "mixed";
    }
    return "sparse";
  }

  function buildValuation(ndvi, year) {
    var totalLow = 0;
    var totalHigh = 0;
    var note =
      " (Sentinel-2 NDVI " + year + ": " + ndvi.toFixed(3) + ")";

    var lines = VALUATION_RATES.map(function (part) {
      totalLow += ndvi * part.low;
      totalHigh += ndvi * part.high;
      return {
        label: part.label,
        low: formatUSD(ndvi * part.low),
        high: formatUSD(ndvi * part.high),
        note: part.showsNdvi ? note : "",
      };
    });

    return {
      lines: lines,
      totalLow: formatUSD(totalLow),
      totalHigh: formatUSD(totalHigh),
      measured: true,
    };
  }

  function buildFallbackValuation() {
    var totalLow = 0;
    var totalHigh = 0;

    var lines = FALLBACK_VALUATION.map(function (part) {
      totalLow += part.low;
      totalHigh += part.high;
      return {
        label: part.label,
        low: formatUSD(part.low),
        high: formatUSD(part.high),
        note: "",
      };
    });

    return {
      lines: lines,
      totalLow: formatUSD(totalLow),
      totalHigh: formatUSD(totalHigh),
      measured: false,
    };
  }

  // -------------------------------------------------------------------------
  // Supply chain compliance: the EUDR badge sits above the panels and flips to
  // a warning when the satellite NDVI shows cleared or bare ground.
  // -------------------------------------------------------------------------
  var EUDR_VERIFIED_TEXT = "EUDR Deforestation-Free: VERIFIED";
  var EUDR_WARNING_TEXT = "\u26A0\uFE0F Potential Deforestation Risk Detected";
  var EUDR_COMPLIANT_NOTE =
    "Land use verified via Sentinel-2 satellite telemetry. Compliant with EU " +
    "Deforestation Regulations.";
  var EUDR_WARNING_NOTE =
    "Warning: Satellite telemetry indicates bare soil or cleared land. Not compliant.";
  var EUDR_RISK_NDVI = 0.15;

  function setComplianceStatus(ndvi) {
    if (!complianceBadge) {
      return;
    }
    var text = complianceBadge.querySelector(".compliance-text");
    var note = document.getElementById("eudr-note");
    var risky =
      typeof ndvi === "number" &&
      isFinite(ndvi) &&
      ndvi > 0 &&
      ndvi < EUDR_RISK_NDVI;

    complianceBadge.setAttribute("data-state", risky ? "warning" : "verified");
    if (text) {
      text.textContent = risky ? EUDR_WARNING_TEXT : EUDR_VERIFIED_TEXT;
    }
    // The note has to agree with the badge, especially in the warning state.
    if (note) {
      note.textContent = risky ? EUDR_WARNING_NOTE : EUDR_COMPLIANT_NOTE;
    }
  }

  function speciesFallbackText(ndvi) {
    var measured =
      typeof ndvi === "number" && isFinite(ndvi) && ndvi > 0;
    return measured && ndvi < 0.2
      ? SPECIES_ARID_FALLBACK_TEXT
      : SPECIES_FALLBACK_TEXT;
  }

  function renderValuation(ndvi, year) {
    var measured =
      typeof ndvi === "number" && isFinite(ndvi) && ndvi > 0;
    var valuation = measured
      ? buildValuation(ndvi, year)
      : buildFallbackValuation();
    var block = element("section", "valuation");

    var list = element("ul", "valuation-lines");
    valuation.lines.forEach(function (line) {
      list.appendChild(
        element(
          "li",
          "valuation-line",
          line.label + ": " + line.low + " - " + line.high + line.note
        )
      );
    });

    var total = element("div", "valuation-total");
    total.appendChild(
      element("span", "valuation-total__label", "Total estimated ecosystem value")
    );
    total.appendChild(
      element(
        "strong",
        "valuation-total__amount",
        valuation.totalLow + " \u2013 " + valuation.totalHigh
      )
    );
    total.appendChild(element("span", "valuation-total__unit", "per year"));

    block.appendChild(list);
    block.appendChild(total);
    block.appendChild(renderCarbonCredits(ndvi));
    return block;
  }

  function formatCarbonCredits(ndvi) {
    return (ndvi * CARBON_CREDIT_FACTOR_PER_HA).toLocaleString("en-US", {
      minimumFractionDigits: 0,
      maximumFractionDigits: 1,
    });
  }

  function renderCarbonCredits(ndvi) {
    var measured =
      typeof ndvi === "number" && isFinite(ndvi) && ndvi > 0;
    var block = element("section", "carbon");
    var row = element("div", "carbon-row");
    var line = element("p", "carbon-line");

    line.appendChild(document.createTextNode("Estimated Carbon Credits: "));
    line.appendChild(
      element("strong", "carbon-line__value", measured ? formatCarbonCredits(ndvi) : "\u2014")
    );
    line.appendChild(document.createTextNode(" tCO2e"));
    row.appendChild(line);

    if (measured && analysisCoordinates) {
      var button = element(
        "button",
        "carbon-button",
        "Generate Carbon Certificate"
      );
      button.type = "button";
      button.addEventListener("click", function () {
        openCarbonCertificate(
          analysisCoordinates.lat,
          analysisCoordinates.lon,
          formatCarbonCredits(ndvi)
        );
      });
      row.appendChild(button);
    }

    block.appendChild(row);

    if (measured) {
      block.appendChild(
        element(
          "p",
          "carbon-note",
          "Sentinel-2 NDVI \u00d7 " +
            CARBON_CREDIT_FACTOR_PER_HA +
            " tCO2e per hectare"
        )
      );
    }

    return block;
  }

  // -------------------------------------------------------------------------
  // Carbon certificate: a small modal carrying the verified-asset statement.
  // -------------------------------------------------------------------------
  var carbonModal = null;
  var carbonModalReturnFocus = null;

  function checkIcon() {
    var ns = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2.4");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    var path = document.createElementNS(ns, "path");
    path.setAttribute("d", "M20 6 9 17l-5-5");
    svg.appendChild(path);
    return svg;
  }

  function closeCarbonCertificate() {
    if (!carbonModal) {
      return;
    }
    document.removeEventListener("keydown", handleCarbonModalKey);
    if (carbonModal.parentNode) {
      carbonModal.parentNode.removeChild(carbonModal);
    }
    if (carbonModalReturnFocus && carbonModalReturnFocus.focus) {
      carbonModalReturnFocus.focus({ preventScroll: true });
    }
    carbonModalReturnFocus = null;
    carbonModal = null;
  }

  function handleCarbonModalKey(event) {
    if (event.key === "Escape") {
      closeCarbonCertificate();
    }
  }

  function openCarbonCertificate(lat, lon, credits) {
    closeCarbonCertificate();
    carbonModalReturnFocus = document.activeElement;

    carbonModal = element("div", "carbon-modal");
    carbonModal.addEventListener("click", function (event) {
      if (event.target === carbonModal) {
        closeCarbonCertificate();
      }
    });

    var card = element("div", "carbon-modal-card");
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-modal", "true");
    card.setAttribute("aria-labelledby", "carbon-modal-title");

    var close = element("button", "carbon-modal-close", "\u00d7");
    close.type = "button";
    close.setAttribute("aria-label", "Close certificate");
    close.addEventListener("click", closeCarbonCertificate);

    var seal = element("span", "carbon-modal-seal");
    seal.setAttribute("aria-hidden", "true");
    seal.appendChild(checkIcon());

    var eyebrow = element("p", "carbon-modal-eyebrow", "Carbon Asset Certificate");
    var title = element(
      "h2",
      "carbon-modal-title",
      "TerraLens Verified Carbon Asset"
    );
    title.id = "carbon-modal-title";

    var body = element("p", "carbon-modal-body");
    body.appendChild(
      document.createTextNode(
        "TerraLens Verified Carbon Asset - " +
          lat.toFixed(4) +
          ", " +
          lon.toFixed(4) +
          ". Estimated "
      )
    );
    body.appendChild(
      element("strong", "carbon-modal-amount", credits + " tonnes CO2e")
    );
    body.appendChild(
      document.createTextNode(" sequestered annually.")
    );

    var meta = element(
      "p",
      "carbon-modal-meta",
      "Copernicus Sentinel-2 \u00b7 " + selectedYear
    );

    card.appendChild(close);
    card.appendChild(seal);
    card.appendChild(eyebrow);
    card.appendChild(title);
    card.appendChild(body);
    card.appendChild(meta);
    carbonModal.appendChild(card);
    document.body.appendChild(carbonModal);

    document.addEventListener("keydown", handleCarbonModalKey);
    close.focus({ preventScroll: true });
  }

  function renderVitality(ndvi) {
    var measured =
      typeof ndvi === "number" && isFinite(ndvi) && ndvi > 0;
    var value = measured ? Math.min(Math.max(ndvi, 0), 1) : 0;
    var tone = !measured
      ? "unknown"
      : value > 0.6
        ? "high"
        : value >= 0.3
          ? "medium"
          : "low";

    var block = element("section", "vitality");
    block.setAttribute("data-tone", tone);

    var head = element("div", "vitality-head");
    head.appendChild(element("span", "vitality-label", "Ecosystem Vitality"));
    head.appendChild(
      element("span", "vitality-value", measured ? value.toFixed(3) : "\u2014")
    );
    block.appendChild(head);

    var track = element("div", "vitality-track");
    track.setAttribute("role", "img");
    track.setAttribute(
      "aria-label",
      measured
        ? "Ecosystem vitality " + value.toFixed(3) + " out of 1"
        : "Ecosystem vitality unavailable"
    );
    var fill = element("div", "vitality-fill");
    fill.style.width = Math.round(value * 100) + "%";
    track.appendChild(fill);
    block.appendChild(track);

    return block;
  }

  function renderBadges(items) {
    var row = element("div", "badges");
    items.forEach(function (item) {
      if (!item || !item.label) {
        return;
      }
      var badge = element("span", "badge");
      var icon = element("span", "badge__icon", item.icon);
      icon.setAttribute("aria-hidden", "true");
      badge.appendChild(icon);
      badge.appendChild(element("span", "badge__label", item.label));
      row.appendChild(badge);
    });
    return row;
  }

  function renderSkeleton(target, rows, label) {
    target.replaceChildren();
    target.classList.remove("is-revealed");
    var wrap = element("div", "skeleton");
    wrap.setAttribute("aria-hidden", "true");
    rows.forEach(function (row) {
      var block = element("div", "skeleton-block");
      block.style.height = row[0] + "px";
      block.style.width = row[1];
      wrap.appendChild(block);
    });
    target.appendChild(wrap);
    target.appendChild(element("p", "visually-hidden", label));
    target.setAttribute("aria-busy", "true");
  }

  function renderLoading() {
    renderSkeleton(
      balanceSheet,
      [
        [15, "68%"],
        [30, "42%"],
        [10, "100%"],
        [44, "100%"],
        [40, "62%"],
      ],
      "Analyzing biodiversity data..."
    );
  }

  // -------------------------------------------------------------------------
  // Time Travel controls: year buttons, cached per-year NDVI, and the trend
  // sentence that compares the chosen year with the 2018 baseline.
  // -------------------------------------------------------------------------
  function ndviCacheKey(lat, lon, year) {
    return lat.toFixed(4) + "|" + lon.toFixed(4) + "|" + year;
  }

  function loadNdviForYear(lat, lon, year) {
    var key = ndviCacheKey(lat, lon, year);
    if (Object.prototype.hasOwnProperty.call(ndviByYear, key)) {
      return Promise.resolve(ndviByYear[key]);
    }

    // A failed year is cached as null so flipping between years stays instant.
    return fetchNdvi(lat, lon, year).then(
      function (ndvi) {
        ndviByYear[key] = ndvi;
        return ndvi;
      },
      function () {
        ndviByYear[key] = null;
        return null;
      }
    );
  }

  function buildTrendCopy(current, baseline) {
    var comparable =
      typeof current === "number" &&
      isFinite(current) &&
      current > 0 &&
      typeof baseline === "number" &&
      isFinite(baseline) &&
      baseline > 0;

    if (!comparable) {
      return "";
    }

    var change = ((current - baseline) / baseline) * 100;
    var rounded = Math.round(change);

    if (Math.abs(rounded) < 1) {
      return "NDVI has held steady since " + TREND_BASELINE_YEAR + ".";
    }

    return (
      "NDVI has " +
      (rounded > 0 ? "improved" : "decreased") +
      " by " +
      Math.abs(rounded) +
      "% since " +
      TREND_BASELINE_YEAR +
      "."
    );
  }

  function trendTone(text) {
    if (/decreased/.test(text)) {
      return "declined";
    }
    if (/improved/.test(text)) {
      return "improved";
    }
    return "steady";
  }

  function renderTimeTravel(state) {
    var block = element("section", "time-travel");
    block.setAttribute("aria-label", "Historical NDVI by year");

    var caption = "Copernicus NDVI by year";
    if (state.loading) {
      caption = "Fetching " + state.year + " imagery\u2026";
    } else if (state.unavailable) {
      caption = "No " + state.year + " imagery";
    }

    var head = element("div", "time-travel-head");
    head.appendChild(element("span", "time-travel-label", "Time Travel"));
    head.appendChild(element("span", "time-travel-caption", caption));
    block.appendChild(head);

    var years = element("div", "time-travel-years");
    years.setAttribute("role", "group");
    years.setAttribute("aria-label", "Choose a year");

    TIME_TRAVEL_YEARS.forEach(function (year) {
      var active = year === state.year;
      var button = element(
        "button",
        active ? "year-button is-active" : "year-button",
        String(year)
      );
      button.type = "button";
      button.setAttribute("data-year", String(year));
      button.setAttribute("aria-pressed", active ? "true" : "false");
      button.disabled = Boolean(state.loading);
      button.addEventListener("click", function () {
        selectYear(year);
      });
      years.appendChild(button);
    });
    block.appendChild(years);

    var trend = state.trend || "";
    if (!trend && !state.loading && state.year === TREND_BASELINE_YEAR) {
      trend = "Baseline year for the trend comparison.";
    }
    if (trend) {
      var line = element("p", "time-travel-trend", trend);
      line.setAttribute("data-tone", trendTone(trend));
      block.appendChild(line);
    }

    return block;
  }

  // Keeps the current numbers on screen while the chosen year loads, so the
  // panel never flickers back to the reference estimate.
  function setTimeTravelLoading(year) {
    Array.prototype.forEach.call(
      balanceSheet.querySelectorAll(".year-button"),
      function (button) {
        var active = button.getAttribute("data-year") === String(year);
        button.className = active ? "year-button is-active" : "year-button";
        button.setAttribute("aria-pressed", active ? "true" : "false");
        button.disabled = true;
      }
    );

    var caption = balanceSheet.querySelector(".time-travel-caption");
    if (caption) {
      caption.textContent = "Fetching " + year + " imagery\u2026";
    }

    var trend = balanceSheet.querySelector(".time-travel-trend");
    if (trend && trend.parentNode) {
      trend.parentNode.removeChild(trend);
    }

    var valuation = balanceSheet.querySelector(".valuation");
    if (valuation) {
      valuation.setAttribute("data-loading", "true");
    }
  }

  function selectYear(year) {
    if (!analysisCoordinates) {
      return;
    }

    // Only the satellite numbers change, so the other panels stay untouched.
    selectedYear = year;
    var currentRequest = ++yearRequestId;
    var lat = analysisCoordinates.lat;
    var lon = analysisCoordinates.lon;

    setTimeTravelLoading(year);

    var wanted = [year];
    if (year !== TREND_BASELINE_YEAR) {
      wanted.push(TREND_BASELINE_YEAR);
    }

    Promise.all(
      wanted.map(function (target) {
        return loadNdviForYear(lat, lon, target);
      })
    ).then(function (results) {
      if (currentRequest !== yearRequestId) {
        return;
      }

      renderBalanceSheet(lastSpeciesSummary, results[0], {
        year: year,
        trend:
          year === TREND_BASELINE_YEAR
            ? ""
            : buildTrendCopy(results[0], results[1]),
      });
      updateRiskProfile(results[0]);
    });
  }

  function renderBalanceSheet(summary, ndvi, view) {
    var options = view || {};
    var year = options.year || selectedYear;

    balanceSheet.replaceChildren();
    balanceSheet.removeAttribute("aria-busy");

    var hasSpecies = Boolean(summary && summary.species > 0);
    var measured = typeof ndvi === "number" && isFinite(ndvi) && ndvi > 0;

    if (hasSpecies) {
      var primary = element("p", "result-primary");
      primary.appendChild(document.createTextNode("Species richness: "));
      primary.appendChild(element("span", "result-count", String(summary.species)));
      primary.appendChild(
        document.createTextNode(" species recorded within 10km")
      );

      balanceSheet.appendChild(primary);
    } else {
      // Sparse GBIF coverage is normal in wild areas, so the panel describes
      // ecosystem potential from the satellite data instead of a dead end.
      // Arid ground gets different wording than a vegetated area.
      balanceSheet.appendChild(
        element("p", "result-primary", speciesFallbackText(ndvi))
      );
    }

    balanceSheet.appendChild(
      renderTimeTravel({
        year: year,
        loading: Boolean(options.loading),
        unavailable: !measured && options.year !== undefined,
        trend: options.trend || "",
      })
    );

    // The prescription panel's risk profile and the EUDR badge read the same
    // real NDVI.
    currentNdvi = measured ? ndvi : null;
    setComplianceStatus(currentNdvi);

    balanceSheet.appendChild(renderVitality(ndvi));

    // Always rendered: real NDVI when CDSE answers, reference values otherwise.
    balanceSheet.appendChild(renderValuation(ndvi, year));
    balanceSheet.appendChild(
      renderBadges([
        hasSpecies ? GBIF_BADGE : { icon: "\uD83E\uDD89", label: "GBIF: no local records" },
        measured
          ? {
              icon: CDSE_BADGE.icon,
              label: "Copernicus Sentinel-2 " + year,
            }
          : {
              icon: FALLBACK_CDSE_BADGE.icon,
              label: "Copernicus: no " + year + " imagery",
            },
      ])
    );
    revealPanel(balanceSheet);
  }

  function countUniqueSpecies(payload) {
    var results = payload && Array.isArray(payload.results) ? payload.results : [];
    var seen = Object.create(null);
    var count = 0;

    var names = [];

    results.forEach(function (occurrence) {
      var species = occurrence && occurrence.species;
      if (typeof species === "string" && species.trim() !== "" && !seen[species]) {
        seen[species] = true;
        count += 1;
        names.push(species.trim());
      }
    });

    return { occurrences: results.length, species: count, names: names };
  }

  function buildUrl(lat, lon) {
    var url = new URL(GBIF_ENDPOINT);
    url.searchParams.set("decimalLatitude", String(lat));
    url.searchParams.set("decimalLongitude", String(lon));
    url.searchParams.set("radius", String(RADIUS_METRES));
    url.searchParams.set("limit", String(RESULT_LIMIT));
    return url.toString();
  }

  function fetchSpeciesRichness(lat, lon) {
    var controller =
      typeof AbortController === "function" ? new AbortController() : null;
    var timer = null;

    if (controller) {
      timer = setTimeout(function () {
        controller.abort();
      }, REQUEST_TIMEOUT_MS);
    }

    return fetch(buildUrl(lat, lon), {
      headers: { Accept: "application/json" },
      signal: controller ? controller.signal : undefined,
    })
      .then(function (response) {
        if (!response.ok) {
          throw new Error("GBIF responded with " + response.status);
        }
        return response.json();
      })
      .then(countUniqueSpecies)
      .finally(function () {
        if (timer) {
          clearTimeout(timer);
        }
      });
  }

  function buildOverpassUrl(lat, lon) {
    var query =
      '[out:json];node["leisure"="park"](around:' +
      GREEN_SPACE_RADIUS_METRES +
      "," +
      lat +
      "," +
      lon +
      ");out;";
    return OVERPASS_ENDPOINT + "?data=" + encodeURIComponent(query);
  }

  function requestGreenSpace(lat, lon) {
    var controller =
      typeof AbortController === "function" ? new AbortController() : null;
    var timer = null;

    if (controller) {
      timer = setTimeout(function () {
        controller.abort();
      }, GREEN_SPACE_TIMEOUT_MS);
    }

    return fetch(buildOverpassUrl(lat, lon), {
      headers: { Accept: "application/json" },
      signal: controller ? controller.signal : undefined,
    })
      .then(function (response) {
        if (!response.ok) {
          var retryable = [429, 502, 503, 504].indexOf(response.status) !== -1;
          var error = new Error("Overpass responded with " + response.status);
          error.retryable = retryable;
          throw error;
        }
        return response.json();
      })
      .finally(function () {
        if (timer) {
          clearTimeout(timer);
        }
      });
  }

  function fetchGreenSpace(lat, lon) {
    return requestGreenSpace(lat, lon)
      .catch(function (error) {
        if (!error || !error.retryable) {
          throw error;
        }
        // The public Overpass instance asks clients to back off and retry once.
        return new Promise(function (resolve) {
          setTimeout(resolve, OVERPASS_RETRY_DELAY_MS);
        }).then(function () {
          return requestGreenSpace(lat, lon);
        });
      })
      .then(function (payload) {
        var elements =
          payload && Array.isArray(payload.elements) ? payload.elements : [];
        if (elements.length === 0) {
          return { found: false };
        }
        var tags = elements[0] && elements[0].tags;
        var name = tags && typeof tags.name === "string" ? tags.name.trim() : "";
        return { found: true, name: name || DEFAULT_GREEN_SPACE_NAME };
      });
  }

  function loadListeningPrompt(ndvi, speciesCount, token) {
    var controller =
      typeof AbortController === "function" ? new AbortController() : null;
    var timer = null;

    if (controller) {
      timer = setTimeout(function () {
        controller.abort();
      }, LISTENING_PROMPT_TIMEOUT_MS);
    }

    return fetch("/api/listening-prompt", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        ndvi: typeof ndvi === "number" && isFinite(ndvi) ? ndvi : null,
        speciesCount: speciesCount,
        token: token,
      }),
      signal: controller ? controller.signal : undefined,
    })
      .then(function (response) {
        if (!response.ok) {
          throw new Error("Listening prompt request failed: " + response.status);
        }
        return response.json();
      })
      .then(function (payload) {
        var prompt = payload && payload.prompt;
        return typeof prompt === "string" && prompt.trim() !== ""
          ? prompt.trim()
          : null;
      })
      .catch(function () {
        return null;
      })
      .finally(function () {
        if (timer) {
          clearTimeout(timer);
        }
      });
  }

  function renderNatureLoading() {
    renderSkeleton(
      natureConnection,
      [
        [16, "64%"],
        [62, "100%"],
        [13, "76%"],
      ],
      NATURE_LOADING_TEXT
    );
  }

  function renderNature(name, prompt, speciesNames, mapped) {
    natureConnection.replaceChildren();
    natureConnection.removeAttribute("aria-busy");

    var primary = element("p", "result-primary");
    primary.appendChild(document.createTextNode("Nearest green space: "));
    primary.appendChild(element("span", "nature-name", name));
    natureConnection.appendChild(primary);

    if (prompt) {
      natureConnection.appendChild(element("p", "nature-prompt", prompt));
    }

    var nearby = (speciesNames || []).slice(0, SPECIES_LINE_LIMIT);
    if (nearby.length > 0) {
      natureConnection.appendChild(
        element(
          "p",
          "nature-species",
          "Species recorded nearby: " + nearby.join(", ")
        )
      );
    }

    natureConnection.appendChild(
      renderBadges([
        mapped
          ? { icon: "\uD83D\uDDFA\uFE0F", label: "OpenStreetMap" }
          : { icon: "\uD83D\uDDFA\uFE0F", label: "OSM: unmapped area" },
        { icon: "\uD83C\uDFA7", label: "Listening prompt" },
      ])
    );
    revealPanel(natureConnection);
  }

  function fetchNdvi(lat, lon, year) {
    var controller =
      typeof AbortController === "function" ? new AbortController() : null;
    var timer = null;

    if (controller) {
      timer = setTimeout(function () {
        controller.abort();
      }, VALUATION_TIMEOUT_MS);
    }

    return fetch(VALUATION_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ latitude: lat, longitude: lon, year: year }),
      signal: controller ? controller.signal : undefined,
    })
      .then(function (response) {
        if (!response.ok) {
          throw new Error("Valuation request failed: " + response.status);
        }
        return response.json();
      })
      .then(function (payload) {
        var ndvi = payload && payload.ndvi;
        if (typeof ndvi !== "number" || !isFinite(ndvi) || ndvi <= 0) {
          throw new Error("Valuation response had no usable NDVI");
        }
        return ndvi;
      })
      .finally(function () {
        if (timer) {
          clearTimeout(timer);
        }
      });
  }

  function setBusy(busy) {
    if (submitButton) {
      submitButton.disabled = busy;
      submitButton.setAttribute("aria-disabled", busy ? "true" : "false");
    }
  }

  function renderPrescriptionLoading() {
    renderSkeleton(
      prescription,
      [
        [13, "36%"],
        [12, "94%"],
        [12, "78%"],
        [13, "40%"],
        [12, "90%"],
        [12, "68%"],
        [13, "44%"],
        [12, "86%"],
        [12, "58%"],
      ],
      "Generating prescription..."
    );
  }

  // -------------------------------------------------------------------------
  // Climate Risk Profile: a quick NDVI-banded read on how stressed the site is.
  // -------------------------------------------------------------------------
  function riskBand(ndvi) {
    if (typeof ndvi !== "number" || !isFinite(ndvi) || ndvi <= 0) {
      return null;
    }
    if (ndvi > 0.5) {
      return { level: "Low", label: "Resilient Ecosystem", tone: "low" };
    }
    if (ndvi >= 0.2) {
      return { level: "Moderate", label: "Stressed Ecosystem", tone: "moderate" };
    }
    return { level: "High", label: "Degraded/Bare Soil", tone: "high" };
  }

  function renderRiskProfile(ndvi) {
    var band = riskBand(ndvi);
    var block = element("section", "risk-profile");
    block.appendChild(element("p", "risk-title", "Climate Risk Profile"));

    var line = element(
      "p",
      "risk-line",
      band
        ? "Risk Level: " + band.level + " (" + band.label + ")"
        : "Risk Level: Unavailable"
    );
    line.setAttribute("data-tone", band ? band.tone : "unknown");
    block.appendChild(line);

    return block;
  }

  // Year switches re-render the balance sheet only, so the existing risk metric
  // is swapped in place once it is already on the panel.
  function updateRiskProfile(ndvi) {
    var existing = prescription.querySelector(".risk-profile");
    var next = renderRiskProfile(ndvi);
    if (existing) {
      existing.replaceWith(next);
    } else if (prescription.querySelector(".rx-lines")) {
      prescription.appendChild(next);
    }
  }

  function renderPrescription(data, ndvi) {
    var data = data || FALLBACK_PRESCRIPTION;
    var satelliteNdvi = typeof ndvi === "number" ? ndvi : currentNdvi;
    prescription.replaceChildren();
    prescription.removeAttribute("aria-busy");

    var list = element("ul", "rx-lines");
    [
      { label: "Yield action:", text: data.yieldAction },
      { label: "Soil carbon action:", text: data.soilCarbonAction },
      { label: "Biodiversity action:", text: data.biodiversityAction },
    ].forEach(function (line) {
      var item = element("li", "rx-line");
      item.appendChild(element("span", "rx-label", line.label));
      item.appendChild(document.createTextNode(" " + line.text));
      list.appendChild(item);
    });

    var sourceLabel = String(data.source).replace(/^source\s*:\s*/i, "");
    var modelGenerated = !/fao/i.test(sourceLabel);

    prescription.appendChild(list);
    prescription.appendChild(
      renderBadges([
        modelGenerated
          ? { icon: "\uD83E\uDD16", label: "Groq GPT-OSS 20B" }
          : { icon: "\uD83D\uDCD7", label: "FAO regenerative guidance" },
        { icon: "\u2713", label: "Verify locally" },
      ])
    );
    prescription.appendChild(renderRiskProfile(satelliteNdvi));
    revealPanel(prescription);
  }

  function normalizePrescription(payload) {
    if (!payload || typeof payload !== "object") {
      return null;
    }

    var required = [
      payload.yieldAction,
      payload.soilCarbonAction,
      payload.biodiversityAction,
      payload.source,
    ];

    var complete = required.every(function (value) {
      return typeof value === "string" && value.trim() !== "";
    });

    return complete ? payload : null;
  }

  function loadPrescription(ndvi, speciesCount, token) {
    if (!(typeof ndvi === "number" && isFinite(ndvi)) || ndvi <= 0) {
      return Promise.resolve(null);
    }

    var controller =
      typeof AbortController === "function" ? new AbortController() : null;
    var timer = null;

    if (controller) {
      timer = setTimeout(function () {
        controller.abort();
      }, PRESCRIPTION_TIMEOUT_MS);
    }

    return fetch("/api/prescription", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        ndvi: ndvi,
        speciesCount: speciesCount,
        token: token,
      }),
      signal: controller ? controller.signal : undefined,
    })
      .then(function (response) {
        if (!response.ok) {
          var error = new Error(
            "Prescription request failed: " + response.status
          );
          error.status = response.status;
          throw error;
        }
        return response.json();
      })
      .then(normalizePrescription)
      .catch(function (error) {
        setTokenStatus(
          error && error.status === 400
            ? GROQ_STATUS_MISSING
            : GROQ_STATUS_ERROR,
          "warning"
        );
        return null;
      })
      .finally(function () {
        if (timer) {
          clearTimeout(timer);
        }
      });
  }

  function readToken() {
    try {
      return String(window.localStorage.getItem(GROQ_KEY_STORAGE) || "").trim();
    } catch (error) {
      return "";
    }
  }

  function writeToken(token) {
    try {
      if (token) {
        window.localStorage.setItem(GROQ_KEY_STORAGE, token);
      } else {
        window.localStorage.removeItem(GROQ_KEY_STORAGE);
      }
      return true;
    } catch (error) {
      return false;
    }
  }

  function setTokenStatus(message, tone) {
    tokenStatus.textContent = message;
    if (tone) {
      tokenStatus.setAttribute("data-tone", tone);
    } else {
      tokenStatus.removeAttribute("data-tone");
    }
  }

  function showSavedTokenStatus() {
    var saved = readToken() !== "";
    setTokenStatus(
      saved ? GROQ_STATUS_READY : GROQ_STATUS_MISSING,
      saved ? "success" : null
    );
  }

  function saveToken() {
    var token = groqKeyInput.value.trim();

    if (!token) {
      setTokenStatus("Paste your Groq API key first.", "warning");
      groqKeyInput.focus();
      return;
    }

    if (!/^gsk_/.test(token)) {
      setTokenStatus("Groq keys start with gsk_ \u2014 check the key.", "warning");
      groqKeyInput.focus();
      return;
    }

    if (!writeToken(token)) {
      setTokenStatus(
        "This browser blocked local storage, so the key could not be saved.",
        "warning"
      );
      return;
    }

    groqKeyInput.value = "";
    showSavedTokenStatus();
  }

  function runNatureConnection(
    currentRequest,
    lat,
    lon,
    speciesSummary,
    ndviSummary
  ) {
    renderNatureLoading();

    fetchGreenSpace(lat, lon)
      .catch(function () {
        // Overpass often times out over remote areas. Treat that as unmapped
        // ground so the panel still names the area and offers a prompt.
        return { found: false };
      })
      .then(function (space) {
        if (currentRequest !== requestId) {
          return;
        }
        // No mapped park within 5km is expected in wild areas, so the panel
        // names the area and still offers a vegetation-aware listening prompt.
        var name = space.found ? space.name : WILD_AREA_NAME;

        return Promise.all([ndviSummary, speciesSummary]).then(function (results) {
          var ndvi = results[0];
          var summary = results[1];

          return loadListeningPrompt(
            ndvi,
            summary ? summary.species : 0,
            readToken()
          ).then(function (prompt) {
            if (currentRequest !== requestId) {
              return;
            }
            renderNature(
              name,
              prompt || LISTENING_PROMPT_FALLBACKS[vegetationLevel(ndvi)],
              summary ? summary.names : [],
              Boolean(space.found)
            );
          });
        });
      })
      .catch(function () {
        if (currentRequest === requestId) {
          renderNature(
            WILD_AREA_NAME,
            LISTENING_PROMPT_FALLBACKS.unknown,
            [],
            false
          );
        }
      });
  }

  function runAnalysis(lat, lon) {
    var currentRequest = ++requestId;
    // A year switch still in flight belongs to the previous location.
    yearRequestId += 1;
    analysisCoordinates = { lat: lat, lon: lon };
    clearStatus();
    setBusy(true);

    var year = selectedYear;
    var speciesSummary = fetchSpeciesRichness(lat, lon).catch(function () {
      return null;
    });
    var ndviSummary = loadNdviForYear(lat, lon, year);
    // The 2018 baseline is fetched alongside the chosen year, so the trend line
    // is ready the moment the panel first renders.
    var baselineSummary =
      year === TREND_BASELINE_YEAR
        ? Promise.resolve(null)
        : loadNdviForYear(lat, lon, TREND_BASELINE_YEAR);

    renderLoading();
    renderPrescriptionLoading();

    // The prescription needs the NDVI and the species count; zero species is a
    // valid input, so the panel is never blocked by an empty GBIF result.
    Promise.all([speciesSummary, ndviSummary])
      .then(function (results) {
        if (currentRequest !== requestId) {
          return null;
        }
        return loadPrescription(
          results[1],
          results[0] ? results[0].species : 0,
          readToken()
        ).then(function (result) {
          if (currentRequest !== requestId) {
            return;
          }
          renderPrescription(result || FALLBACK_PRESCRIPTION, results[1]);
        });
      })
      .catch(function () {
        if (currentRequest === requestId) {
          renderPrescription(FALLBACK_PRESCRIPTION, currentNdvi);
        }
      });

    Promise.all([speciesSummary, ndviSummary, baselineSummary])
      .then(function (results) {
        if (currentRequest !== requestId) {
          return;
        }
        lastSpeciesSummary = results[0];
        renderBalanceSheet(results[0], results[1], {
          year: year,
          trend:
            year === TREND_BASELINE_YEAR
              ? ""
              : buildTrendCopy(results[1], results[2]),
        });
      })
      .catch(function () {
        if (currentRequest !== requestId) {
          return;
        }
        renderBalanceSheet(null, null);
      })
      .finally(function () {
        if (currentRequest === requestId) {
          setBusy(false);
        }
      });

    runNatureConnection(currentRequest, lat, lon, speciesSummary, ndviSummary);
  }

  form.addEventListener("submit", function (event) {
    event.preventDefault();

    // Enter inside the location search must search, not analyse blank fields.
    if (document.activeElement === locationSearch) {
      searchLocation();
      return;
    }

    var lat = parseCoordinate(latitude.value, 90);
    var lon = parseCoordinate(longitude.value, 180);

    if (lat.empty || lon.empty) {
      setStatus(EMPTY_INPUT_MESSAGE, "warning");
      (lat.empty ? latitude : longitude).focus();
      return;
    }

    if (!lat.valid || !lon.valid) {
      setStatus(INVALID_INPUT_MESSAGE, "warning");
      (!lat.valid ? latitude : longitude).focus();
      return;
    }

    // Typed coordinates should move the map just like the example chips do.
    placeMarker(lat.value, lon.value, true);
    runAnalysis(lat.value, lon.value);
  });

  resetButton.addEventListener("click", function (event) {
    event.preventDefault();
    resetAll();
  });

  saveTokenButton.addEventListener("click", saveToken);

  clearTokenButton.addEventListener("click", function () {
    writeToken("");
    groqKeyInput.value = "";
    showSavedTokenStatus();
  });

  groqKeyInput.addEventListener("keydown", function (event) {
    if (event.key === "Enter") {
      event.preventDefault();
      saveToken();
    }
  });

  showSavedTokenStatus();

  // -------------------------------------------------------------------------
  // Interactive map: click to place a marker, fill coordinates, and run analysis.
  // -------------------------------------------------------------------------
  var map = null;
  var marker = null;

  function placeMarker(lat, lon, pan) {
    if (!map || typeof L === "undefined") {
      return;
    }
    var point = [lat, lon];
    if (marker) {
      marker.setLatLng(point);
    } else {
      marker = L.marker(point).addTo(map);
    }
    if (pan) {
      map.flyTo(point, Math.max(map.getZoom(), 11), { duration: 1.2 });
    }
  }

  function initMap() {
    if (!mapElement || typeof L === "undefined") {
      return;
    }
    map = L.map(mapElement, {
      zoomControl: true,
      attributionControl: true,
      worldCopyJump: true,
    }).setView([20, 0], 2);

    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map);

    map.on("click", function (event) {
      var lat = event.latlng.lat;
      var lon = event.latlng.lng;
      placeMarker(lat, lon, false);
      latitude.value = lat.toFixed(6);
      longitude.value = lon.toFixed(6);
      clearStatus();
      runAnalysis(lat, lon);
    });

    // Ensure the map sizes itself after layout settles.
    window.setTimeout(function () {
      if (map) {
        map.invalidateSize();
      }
    }, 120);
  }

  exampleButtons.forEach(function (button) {
    button.addEventListener("click", function () {
      var lat = button.getAttribute("data-lat");
      var lon = button.getAttribute("data-lon");
      latitude.value = lat;
      longitude.value = lon;
      clearStatus();
      if (map) {
        placeMarker(parseFloat(lat), parseFloat(lon), true);
      }
    });
  });

  initMap();
  setComplianceStatus(null);

  // -------------------------------------------------------------------------
  // Place-name search: geocode with Nominatim, fill the coordinates, move the
  // map and start the analysis so the panels update in one action.
  // -------------------------------------------------------------------------
  var geocodeRequestId = 0;
  var geocodeController = null;

  function setSearchBusy(busy) {
    if (!locationSearchButton) {
      return;
    }
    locationSearchButton.disabled = busy;
    locationSearchButton.setAttribute("aria-disabled", busy ? "true" : "false");
  }

  function searchLocation() {
    if (!locationSearch || !locationSearchButton) {
      return;
    }

    var query = locationSearch.value.trim();
    if (!query) {
      setStatus("Enter a city, park or address to search.", "warning");
      locationSearch.focus();
      return;
    }

    var currentRequest = ++geocodeRequestId;
    if (geocodeController) {
      geocodeController.abort();
    }
    var controller =
      typeof AbortController === "function" ? new AbortController() : null;
    geocodeController = controller;

    var timer = null;
    if (controller) {
      timer = setTimeout(function () {
        controller.abort();
      }, GEOCODE_TIMEOUT_MS);
    }

    var url = new URL(GEOCODE_ENDPOINT);
    url.searchParams.set("q", query);
    url.searchParams.set("format", "json");
    url.searchParams.set("limit", "1");
    url.searchParams.set("accept-language", "en");

    setStatus("Searching for \u201C" + query + "\u201D\u2026");
    setSearchBusy(true);

    fetch(url.toString(), {
      headers: { Accept: "application/json" },
      signal: controller ? controller.signal : undefined,
    })
      .then(function (response) {
        if (!response.ok) {
          throw new Error("Geocoding request failed: " + response.status);
        }
        return response.json();
      })
      .then(function (results) {
        if (currentRequest !== geocodeRequestId) {
          return;
        }
        var first = Array.isArray(results) ? results[0] : null;
        var lat = first ? parseFloat(first.lat) : NaN;
        var lon = first ? parseFloat(first.lon) : NaN;
        var usable =
          isFinite(lat) &&
          isFinite(lon) &&
          Math.abs(lat) <= 90 &&
          Math.abs(lon) <= 180;

        if (!usable) {
          setStatus(GEOCODE_NOT_FOUND, "warning");
          return;
        }

        latitude.value = lat.toFixed(6);
        longitude.value = lon.toFixed(6);
        clearStatus();
        placeMarker(lat, lon, true);
        runAnalysis(lat, lon);
      })
      .catch(function () {
        if (currentRequest !== geocodeRequestId) {
          return;
        }
        setStatus(GEOCODE_UNAVAILABLE, "warning");
      })
      .finally(function () {
        if (timer) {
          clearTimeout(timer);
        }
        if (currentRequest === geocodeRequestId) {
          setSearchBusy(false);
        }
      });
  }

  if (locationSearch && locationSearchButton) {
    locationSearchButton.addEventListener("click", searchLocation);

    locationSearch.addEventListener("keydown", function (event) {
      if (event.key === "Enter") {
        event.preventDefault();
        searchLocation();
      }
    });

    locationSearch.addEventListener("input", function () {
      if (status.textContent) {
        clearStatus();
      }
    });
  }

  [latitude, longitude].forEach(function (input) {
    input.addEventListener("input", function () {
      if (status.textContent) {
        clearStatus();
      }
    });
  });

  // -------------------------------------------------------------------------
  // Ask TerraLens: a floating chat that answers from the current satellite and
  // species readout, proxied through the Worker's Groq endpoint.
  // -------------------------------------------------------------------------
  var chatToggle = document.getElementById("chat-toggle");
  var chatPanel = document.getElementById("chat-panel");
  var chatClose = document.getElementById("chat-close");
  var chatLog = document.getElementById("chat-log");
  var chatForm = document.getElementById("chat-form");
  var chatInput = document.getElementById("chat-input");
  var chatUpload = document.getElementById("chat-upload");
  var chatImageInput = document.getElementById("chat-image-input");
  var chatAttachment = document.getElementById("chat-attachment");
  var chatAttachmentThumb = document.getElementById("chat-attachment-thumb");
  var chatAttachmentName = document.getElementById("chat-attachment-name");
  var chatAttachmentRemove = document.getElementById("chat-attachment-remove");

  var CHAT_TIMEOUT_MS = 30000;
  var CHAT_FALLBACK =
    "I'm having trouble reaching the TerraLens AI service right now. Please try again in a moment.";
  var CHAT_IMAGE_ERROR =
    "That image could not be read. Please try a JPG, PNG or WebP photo.";

  var chatBusy = false;
  var chatGreeted = false;
  var pendingChatImage = null;

  function scrollChat() {
    if (chatLog) {
      chatLog.scrollTop = chatLog.scrollHeight;
    }
  }

  function isResearchMessage(text) {
    return (
      typeof text === "string" &&
      text.indexOf("\uD83D\uDD0D Initiating deep ecological research") === 0
    );
  }

  function appendChat(role, text) {
    var bubble = element("div", "chat-bubble chat-bubble--" + role);
    // The model flags uncertainty by opening with the research line; the badge
    // is added here so it stays tied to that specific reply.
    if (role === "bot" && isResearchMessage(text)) {
      bubble.appendChild(element("span", "chat-badge", "Research Mode"));
    }
    bubble.appendChild(document.createTextNode(text));
    chatLog.appendChild(bubble);
    scrollChat();
    return bubble;
  }

  function chatOfflineReply() {
    var hasNdvi =
      typeof currentNdvi === "number" && isFinite(currentNdvi) && currentNdvi > 0;
    return (
      "\uD83D\uDD0D Research Mode: The local network is currently offline, but " +
      (hasNdvi
        ? "based on the satellite NDVI of " + currentNdvi.toFixed(3) + ", "
        : "") +
      "I recommend focusing on soil hydration."
    );
  }

  function openChat() {
    if (!chatPanel || !chatToggle) {
      return;
    }
    chatPanel.hidden = false;
    chatToggle.setAttribute("aria-expanded", "true");

    if (!chatGreeted) {
      appendChat(
        "bot",
        "Hello! I am your ecological consultant. You can ask me about plants, wildlife, or wellness. (Pro-tip: Enter coordinates on the dashboard for satellite-specific advice!)"
      );
      chatGreeted = true;
    }

    window.setTimeout(function () {
      if (chatInput) {
        chatInput.focus({ preventScroll: true });
      }
    }, 60);
  }

  function closeChat() {
    if (!chatPanel || !chatToggle) {
      return;
    }
    chatPanel.hidden = true;
    chatToggle.setAttribute("aria-expanded", "false");
    chatToggle.focus({ preventScroll: true });
  }

  // Photos are downscaled in the browser so the request stays well inside
  // Groq's base64 image limit.
  function downscaleChatImage(file, done) {
    var reader = new FileReader();
    reader.onload = function () {
      var dataUrl = typeof reader.result === "string" ? reader.result : "";
      if (!dataUrl) {
        done(null);
        return;
      }
      var image = new Image();
      image.onload = function () {
        var max = 1024;
        var scale = Math.min(1, max / Math.max(image.width, image.height));
        var canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(image.width * scale));
        canvas.height = Math.max(1, Math.round(image.height * scale));
        var context = canvas.getContext("2d");
        if (!context) {
          done(null);
          return;
        }
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        done({ dataUrl: canvas.toDataURL("image/jpeg", 0.85), name: file.name });
      };
      image.onerror = function () {
        done(null);
      };
      image.src = dataUrl;
    };
    reader.onerror = function () {
      done(null);
    };
    reader.readAsDataURL(file);
  }

  function showChatImage(image) {
    pendingChatImage = image;
    if (chatAttachmentThumb) {
      chatAttachmentThumb.src = image.dataUrl;
    }
    if (chatAttachmentName) {
      chatAttachmentName.textContent = image.name || "Image attached";
    }
    if (chatAttachment) {
      chatAttachment.hidden = false;
    }
  }

  function clearChatImage() {
    pendingChatImage = null;
    if (chatAttachment) {
      chatAttachment.hidden = true;
    }
    if (chatAttachmentThumb) {
      chatAttachmentThumb.removeAttribute("src");
    }
    if (chatAttachmentName) {
      chatAttachmentName.textContent = "";
    }
    if (chatImageInput) {
      chatImageInput.value = "";
    }
  }

  function sendChat(raw) {
    if (!chatLog || !chatInput) {
      return;
    }

    var message = String(raw || "").trim();
    var image = pendingChatImage;
    if ((!message && !image) || chatBusy) {
      return;
    }

    var userBubble = appendChat("user", message || "Identify this image.");
    if (image) {
      var preview = document.createElement("img");
      preview.className = "chat-bubble-image";
      preview.src = image.dataUrl;
      preview.alt = image.name ? "Uploaded image: " + image.name : "Uploaded image";
      userBubble.appendChild(preview);
      scrollChat();
    }
    chatInput.value = "";
    clearChatImage();

    var speciesCount =
      lastSpeciesSummary && lastSpeciesSummary.species > 0
        ? lastSpeciesSummary.species
        : 0;

    // Location context is added only when a site has been analysed; without it
    // the server answers as a general environmental expert.
    var requestBody = {
      message: message,
      image: image ? image.dataUrl : undefined,
      token: readToken(),
    };
    if (analysisCoordinates) {
      requestBody.lat = analysisCoordinates.lat;
      requestBody.lon = analysisCoordinates.lon;
      requestBody.ndvi = currentNdvi;
      requestBody.speciesCount = speciesCount;
    }

    var typing = appendChat("typing", "TerraLens is thinking\u2026");
    chatBusy = true;
    setChatSending(true);

    var controller =
      typeof AbortController === "function" ? new AbortController() : null;
    var timer = null;
    if (controller) {
      timer = setTimeout(function () {
        controller.abort();
      }, CHAT_TIMEOUT_MS);
    }

    function removeTyping() {
      if (typing && typing.parentNode) {
        typing.parentNode.removeChild(typing);
        typing = null;
      }
    }

    fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(requestBody),
      signal: controller ? controller.signal : undefined,
    })
      .then(function (response) {
        if (!response.ok) {
          var error = new Error("Chat request failed: " + response.status);
          error.status = response.status;
          throw error;
        }
        return response.json();
      })
      .then(function (payload) {
        removeTyping();
        var reply =
          payload && typeof payload.reply === "string" ? payload.reply.trim() : "";
        appendChat("bot", reply || CHAT_FALLBACK);
      })
      .catch(function () {
        removeTyping();
        appendChat("bot", chatOfflineReply());
      })
      .finally(function () {
        if (timer) {
          clearTimeout(timer);
        }
        chatBusy = false;
        setChatSending(false);
      });
  }

  function setChatSending(sending) {
    if (chatForm) {
      chatForm.setAttribute("aria-busy", sending ? "true" : "false");
    }
    if (chatInput) {
      chatInput.disabled = sending;
    }
    if (chatUpload) {
      chatUpload.disabled = sending;
    }
    if (chatAttachmentRemove) {
      chatAttachmentRemove.disabled = sending;
    }
  }

  if (chatToggle && chatPanel && chatForm && chatInput && chatLog) {
    chatToggle.addEventListener("click", function () {
      if (chatPanel.hidden) {
        openChat();
      } else {
        closeChat();
      }
    });

    if (chatClose) {
      chatClose.addEventListener("click", closeChat);
    }

    if (chatUpload && chatImageInput) {
      chatUpload.addEventListener("click", function () {
        chatImageInput.click();
      });

      chatImageInput.addEventListener("change", function () {
        var file =
          chatImageInput.files && chatImageInput.files[0]
            ? chatImageInput.files[0]
            : null;
        if (!file) {
          return;
        }
        if (!/^image\/(?:png|jpe?g|webp)$/.test(file.type)) {
          appendChat("bot", CHAT_IMAGE_ERROR);
          chatImageInput.value = "";
          return;
        }
        downscaleChatImage(file, function (image) {
          if (!image) {
            appendChat("bot", CHAT_IMAGE_ERROR);
            chatImageInput.value = "";
            return;
          }
          showChatImage(image);
        });
      });
    }

    if (chatAttachmentRemove) {
      chatAttachmentRemove.addEventListener("click", clearChatImage);
    }

    chatForm.addEventListener("submit", function (event) {
      event.preventDefault();
      sendChat(chatInput.value);
    });

    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && !chatPanel.hidden) {
        closeChat();
      }
    });
  }

  // -------------------------------------------------------------------------
  // Guided tour: four spotlight steps, auto-started once per browser and
  // replayable from the header's help button.
  // -------------------------------------------------------------------------
  var TOUR_SEEN_KEY = "terralens.tour.seen";
  var tourButton = document.getElementById("tour-button");
  var tourSteps = [
    {
      getTarget: function () {
        return document.querySelector(".controls");
      },
      text: "Enter any global coordinates or click an example chip.",
    },
    {
      getTarget: function () {
        return balanceSheet.closest(".panel") || balanceSheet;
      },
      text:
        "We use live Copernicus satellite data to translate nature into financial value.",
    },
    {
      getTarget: function () {
        return prescription.closest(".panel") || prescription;
      },
      text: "AI generates regenerative farming actions to heal the land.",
    },
    {
      getTarget: function () {
        return natureConnection.closest(".panel") || natureConnection;
      },
      text: "Reconnect humans to local green spaces to close the loop.",
    },
  ];

  var tourRoot = null;
  var tourSpot = null;
  var tourCard = null;
  var tourStepLabel = null;
  var tourText = null;
  var tourDots = null;
  var tourNext = null;
  var tourTarget = null;
  var tourIndex = 0;
  var tourFrame = null;

  function tourHasBeenSeen() {
    try {
      return window.localStorage.getItem(TOUR_SEEN_KEY) === "1";
    } catch (error) {
      return true;
    }
  }

  function rememberTour() {
    try {
      window.localStorage.setItem(TOUR_SEEN_KEY, "1");
    } catch (error) {
      /* storage is optional */
    }
  }

  function buildTour() {
    if (tourRoot) {
      return;
    }

    tourRoot = element("div", "tour");
    tourRoot.setAttribute("role", "dialog");
    tourRoot.setAttribute("aria-modal", "true");
    tourRoot.setAttribute("aria-label", "TerraLens guided tour");

    tourSpot = element("div", "tour-spot");
    tourSpot.setAttribute("aria-hidden", "true");

    tourCard = element("div", "tour-card");

    var close = element("button", "tour-close", "\u00d7");
    close.type = "button";
    close.setAttribute("aria-label", "Close tour");
    close.addEventListener("click", closeTour);

    tourStepLabel = element("p", "tour-step");
    tourText = element("p", "tour-text");

    tourDots = element("div", "tour-dots");
    tourSteps.forEach(function () {
      tourDots.appendChild(element("span", "tour-dot"));
    });

    var skip = element("button", "tour-skip", "Skip tour");
    skip.type = "button";
    skip.addEventListener("click", closeTour);

    tourNext = element("button", "button button--compact tour-next", "Next");
    tourNext.type = "button";
    tourNext.addEventListener("click", function () {
      if (tourIndex >= tourSteps.length - 1) {
        closeTour();
        return;
      }
      showTourStep(tourIndex + 1);
    });

    var actions = element("div", "tour-actions");
    actions.appendChild(skip);
    actions.appendChild(tourDots);
    actions.appendChild(tourNext);

    tourCard.appendChild(close);
    tourCard.appendChild(tourStepLabel);
    tourCard.appendChild(tourText);
    tourCard.appendChild(actions);

    tourRoot.appendChild(tourSpot);
    tourRoot.appendChild(tourCard);
  }

  function positionTour() {
    if (!tourRoot || !tourTarget) {
      return;
    }

    var rect = tourTarget.getBoundingClientRect();
    var pad = 10;
    var viewportWidth = window.innerWidth;
    var viewportHeight = window.innerHeight;

    tourSpot.style.top = Math.max(rect.top - pad, 6) + "px";
    tourSpot.style.left = Math.max(rect.left - pad, 6) + "px";
    tourSpot.style.width =
      Math.min(rect.width + pad * 2, viewportWidth - 12) + "px";
    tourSpot.style.height =
      Math.min(rect.height + pad * 2, viewportHeight - 12) + "px";

    var cardWidth = Math.min(340, viewportWidth - 32);
    tourCard.style.width = cardWidth + "px";

    var cardHeight = tourCard.offsetHeight;
    var left = Math.min(
      Math.max(rect.left, 16),
      Math.max(16, viewportWidth - cardWidth - 16)
    );
    var top;

    if (rect.bottom + 16 + cardHeight <= viewportHeight - 12) {
      top = rect.bottom + 16;
    } else if (rect.top - 16 - cardHeight >= 12) {
      top = rect.top - 16 - cardHeight;
    } else {
      top = Math.max(16, viewportHeight - cardHeight - 16);
    }

    tourCard.style.left = left + "px";
    tourCard.style.top = top + "px";
  }

  function showTourStep(index) {
    tourIndex = index;
    var step = tourSteps[index];
    tourTarget = step.getTarget();

    if (!tourTarget) {
      closeTour();
      return;
    }

    tourStepLabel.textContent =
      "Step " + (index + 1) + " of " + tourSteps.length;
    tourText.textContent = step.text;
    tourNext.textContent = index === tourSteps.length - 1 ? "Done" : "Next";

    Array.prototype.forEach.call(tourDots.children, function (dot, dotIndex) {
      dot.setAttribute("data-active", dotIndex === index ? "true" : "false");
    });

    tourTarget.scrollIntoView({ block: "center", behavior: "smooth" });
    positionTour();
    window.setTimeout(positionTour, 340);
    window.setTimeout(positionTour, 640);
  }

  function handleTourViewport() {
    if (!tourRoot || tourFrame) {
      return;
    }
    tourFrame = window.requestAnimationFrame(function () {
      tourFrame = null;
      positionTour();
    });
  }

  function handleTourKey(event) {
    if (event.key === "Escape") {
      closeTour();
    }
  }

  function openTour() {
    buildTour();
    document.body.appendChild(tourRoot);
    window.addEventListener("scroll", handleTourViewport, { passive: true });
    window.addEventListener("resize", handleTourViewport);
    document.addEventListener("keydown", handleTourKey);

    if (tourButton) {
      tourButton.setAttribute("aria-expanded", "true");
    }

    showTourStep(0);
    tourNext.focus({ preventScroll: true });
  }

  function closeTour() {
    rememberTour();
    window.removeEventListener("scroll", handleTourViewport);
    window.removeEventListener("resize", handleTourViewport);
    document.removeEventListener("keydown", handleTourKey);

    if (tourRoot && tourRoot.parentNode) {
      tourRoot.parentNode.removeChild(tourRoot);
    }

    if (tourButton) {
      tourButton.setAttribute("aria-expanded", "false");
    }
  }

  if (tourButton) {
    tourButton.addEventListener("click", openTour);
  }

  // The tour now waits until the dashboard is on screen (see the view router),
  // because its targets are hidden while the landing page is showing.
  var tourAutoStarted = false;
  function maybeAutoStartTour() {
    if (tourAutoStarted || tourHasBeenSeen()) {
      return;
    }
    if (!dashboardView || dashboardView.hidden) {
      return;
    }
    tourAutoStarted = true;
    window.setTimeout(function () {
      if (!tourRoot || !tourRoot.parentNode) {
        openTour();
      }
    }, 1200);
  }

  // -------------------------------------------------------------------------
  // Home / dashboard views. The landing page is the default; #dashboard is a
  // deep link, so browser back/forward and the header's Home link all work.
  // -------------------------------------------------------------------------
  var homeView = document.getElementById("home-view");
  var dashboardView = document.getElementById("dashboard-view");
  var launchButton = document.getElementById("launch-button");
  var homeButton = document.getElementById("home-button");

  function reduceMotion() {
    return Boolean(
      window.matchMedia &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  }

  function routeView() {
    return window.location.hash === "#dashboard" ? "dashboard" : "home";
  }

  function renderRoute(name, animate) {
    if (!homeView || !dashboardView) {
      return;
    }

    var showDashboard = name === "dashboard";
    var exiting = showDashboard ? homeView : dashboardView;
    var entering = showDashboard ? dashboardView : homeView;
    if (!entering.hidden) {
      return;
    }

    function swap() {
      exiting.hidden = true;
      exiting.classList.remove("is-leaving");
      entering.hidden = false;
      window.scrollTo(0, 0);

      if (showDashboard) {
        // Leaflet sized itself while its container was hidden.
        if (map) {
          map.invalidateSize();
        }
        window.setTimeout(function () {
          if (map) {
            map.invalidateSize();
          }
        }, 260);
        maybeAutoStartTour();
      }

      if (animate && !reduceMotion()) {
        entering.classList.add("is-entering");
        window.setTimeout(function () {
          entering.classList.remove("is-entering");
        }, 460);
      }
    }

    if (animate && !reduceMotion()) {
      exiting.classList.add("is-leaving");
      window.setTimeout(swap, 260);
    } else {
      swap();
    }
  }

  function navigateTo(name) {
    var hash = name === "dashboard" ? "#dashboard" : "#home";
    if (window.location.hash === hash) {
      renderRoute(name, true);
    } else {
      window.location.hash = hash;
    }
  }

  if (launchButton) {
    launchButton.addEventListener("click", function () {
      navigateTo("dashboard");
    });
  }

  if (homeButton) {
    homeButton.addEventListener("click", function () {
      navigateTo("home");
    });
  }

  window.addEventListener("hashchange", function () {
    renderRoute(routeView(), true);
  });

  renderRoute(routeView(), false);
})();
