const MIN_INTERVAL_MS = 3000;
const MAX_PROMPT_LENGTH = 240;

const MAX_NDVI_VALUE = 1;
const MAX_TOKEN_LENGTH = 512;
const AI_SOURCE = "Groq openai/gpt-oss-20b";

// Groq is OpenAI-compatible. The key comes from the browser and is proxied
// here so it is never sent to a third-party page.
const GROQ_ENDPOINT = "https://api.groq.com/openai/v1/chat/completions";
const GROQ_MODEL = "openai/gpt-oss-20b";
// Image questions need a multimodal model; gpt-oss is text-only.
const GROQ_VISION_MODELS = [
  "qwen/qwen3.8-27b",
  "meta-llama/llama-4-scout-17b-16e-instruct",
];
const GROQ_TIMEOUT_MS = 20000;
const GROQ_MAX_WORDS = 15;
const CHAT_MAX_MESSAGE_LENGTH = 600;
const CHAT_MAX_TOKENS = 550;
const CHAT_MAX_REPLY_LENGTH = 1200;
const CHAT_MAX_IMAGE_CHARS = 4000000;
const CHAT_RESEARCH_PREFIX =
  "\uD83D\uDD0D Initiating deep ecological research based on local context...";

// Small models do not always follow the opener instruction even when their
// answer is plainly hedged, so the prefix is also enforced here.
const CHAT_UNCERTAINTY_PATTERN =
  /\b(can(?:not|[\u2019']t) (?:give|make|provide|offer) a (?:precise|definitive|reliable|confident)|not 100% certain|i(?:[\u2019']m| am) not (?:certain|sure)|unable to (?:identify|confirm)|insufficient (?:information|detail)|without (?:a|the) (?:photo|image|closer)|without knowing (?:the|which|what|your))/i;

const PRESCRIPTION_PATTERN =
  /yield(?:\s+action)?\s*[:=-]\s*([\s\S]*?)[\s,;]*soil(?:\s+carbon)?(?:\s+action)?\s*[:=-]\s*([\s\S]*?)[\s,;]*bio(?:diversity)?(?:\s+action)?\s*[:=-]\s*([\s\S]*)/i;

// ---------------------------------------------------------------------------
// Copernicus Data Space Ecosystem (CDSE) configuration.
// Credentials are read from the deployment environment (CDSE_CLIENT_ID and
// CDSE_CLIENT_SECRET) so they never live in this file. The placeholders below
// are only a fallback for a local demo.
// ---------------------------------------------------------------------------
const CDSE_CONFIG = {
  client_id: "[PASTE YOUR CLIENT_ID HERE]",
  client_secret: "[PASTE YOUR CLIENT_SECRET HERE]",
  token_url:
    "https://identity.dataspace.copernicus.eu/auth/realms/CDSE/protocol/openid-connect/token",
};

const CDSE_STATISTICS_URL = "https://sh.dataspace.copernicus.eu/api/v1/statistics";
const CDSE_BBOX_SPAN = 0.01;
// A single observation says little about a place (a winter scene reads far
// greener than it looks), so the request spans a full year and the interval
// means are averaged.
const CDSE_WINDOW_MONTHS = 12;
const CDSE_TIMEOUT_MS = 30000;
const CDSE_MAX_NDVI = 1;
// Sentinel-2 L2A imagery starts in 2015, so earlier years cannot be sampled.
const CDSE_YEAR_MIN = 2015;

// The Statistical API requires an evalscript describing the band statistics
// are calculated for, so NDVI (B08, B04) is computed per pixel here.
const NDVI_EVALSCRIPT =
  "//VERSION=3\n" +
  "function setup() {\n" +
  "  return {\n" +
  '    input: [{ bands: ["B04", "B08", "SCL", "dataMask"] }],\n' +
  "    output: [\n" +
  '      { id: "default", bands: 1, sampleType: "FLOAT32" },\n' +
  '      { id: "dataMask", bands: 1 }\n' +
  "    ]\n" +
  "  };\n" +
  "}\n" +
  "\n" +
  "function evaluatePixel(sample) {\n" +
  "  const ndvi = (sample.B08 - sample.B04) / (sample.B08 + sample.B04);\n" +
  "  // Scene classification: drop cloud (8-10) and snow (11) so haze and winter\n" +
  "  // scenes do not drag the vegetation signal down. Shadows are kept because\n" +
  "  // NDVI is a ratio and stays usable under canopy shade.\n" +
  "  const scl = sample.SCL;\n" +
  "  const clear = !(scl === 8 || scl === 9 || scl === 10 || scl === 11);\n" +
  "  return { default: [ndvi], dataMask: [sample.dataMask * (clear ? 1 : 0)] };\n" +
  "}";

const lastRequestByKey = new Map();

const LISTENING_PROMPT_DEFAULT =
  "Write one sentence (under 25 words) telling someone what to listen for or notice in a park. " +
  "Use a warm, inviting tone. Example: 'Listen for the dawn chorus—birds are most vocal in the early morning.'";

// Wild areas often have no mapped park, so the invitation follows the NDVI
// vegetation level instead: dense canopy, mixed cover, or open ground.
const LISTENING_PROMPTS_BY_COVER = {
  dense:
    "Write one sentence (under 25 words) inviting someone in a dense-canopy wild area to listen for layered canopy sounds: " +
    "insects, birds overhead and leaves moving. Warm, inviting tone. " +
    "Example: 'Stand still and let the canopy speak—cicadas, birds and leaves all layer into one hum.'",
  mixed:
    "Write one sentence (under 25 words) inviting someone to listen where trees and open ground meet: " +
    "birds moving through branches and leaves rustling in the breeze. Warm, inviting tone. " +
    "Example: 'Listen for birds threading the treeline and the hush of leaves between gusts.'",
  sparse:
    "Write one sentence (under 25 words) inviting someone in low-vegetation open country to notice the wind " +
    "crossing the ground and the small sounds of insects. Warm, inviting tone. " +
    "Example: 'Listen for the wind combing the dry grass—it carries every small sound with it.'",
};

function buildListeningPromptInstruction(ndvi, speciesCount) {
  let instruction = LISTENING_PROMPT_DEFAULT;
  if (Number.isFinite(ndvi) && ndvi > 0) {
    instruction =
      ndvi >= 0.6
        ? LISTENING_PROMPTS_BY_COVER.dense
        : ndvi >= 0.3
          ? LISTENING_PROMPTS_BY_COVER.mixed
          : LISTENING_PROMPTS_BY_COVER.sparse;
  }

  return (
    instruction +
    " The location has " +
    (Number.isFinite(speciesCount) && speciesCount > 0 ? speciesCount : 0) +
    " species on record."
  );
}

function json(body, status) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function buildPrescriptionPrompt(ndvi, speciesCount) {
  return (
    "Based on an NDVI of " +
    ndvi +
    " for a location with " +
    speciesCount +
    " species, generate three short regenerative farming actions " +
    "(Yield, Soil, Biodiversity) and a one-sentence nature listening prompt. " +
    "Keep each action under 15 words. Format exactly as: " +
    "Yield: [text], Soil: [text], Bio: [text], Listen: [one sentence]."
  );
}

function cleanAction(raw) {
  const text = String(raw)
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[-*•\d.)\s]+/, "")
    .replace(/^["'“”‘’\s]+|["'“”‘’\s]+$/g, "")
    .replace(/[\s,;:.]+$/, "");

  if (!text) {
    return "";
  }

  // Keep the first sentence so trailing commentary never reaches the panel.
  const sentence = text.match(/^[^.!?]*[.!?]/);
  const first = sentence ? sentence[0] : text;
  let words = first.replace(/[.!?]+$/, "").split(" ").filter(Boolean);

  if (words.length > GROQ_MAX_WORDS) {
    words = words.slice(0, GROQ_MAX_WORDS);
    // Never leave a trimmed action ending on a dangling connective.
    while (
      words.length > 1 &&
      /^(and|but|or|with|to|for|of|in|on|the|a|an|using)$/i.test(words[words.length - 1])
    ) {
      words.pop();
    }
  }

  const action = words.join(" ").replace(/[\s,;:.]+$/, "");
  return action ? action + "." : "";
}

function parsePrescription(raw, prompt) {
  if (typeof raw !== "string") {
    return null;
  }

  const trimmed = raw.trim();
  const echoIndex = trimmed.indexOf(prompt);
  const text = (
    echoIndex === -1
      ? trimmed
      : trimmed.slice(0, echoIndex) + trimmed.slice(echoIndex + prompt.length)
  )
    .replace(/```[a-z]*/gi, "")
    .replace(/\*\*|__|`/g, "");

  // The model may append the listening sentence on the same line; drop it so
  // it never lands inside the biodiversity action.
  const match = text.split(/\blisten\s*:/i)[0].match(PRESCRIPTION_PATTERN);
  if (!match) {
    return null;
  }

  const actions = match.slice(1, 4).map(cleanAction);
  if (!actions[0] || !actions[1] || !actions[2]) {
    return null;
  }

  return {
    yieldAction: actions[0],
    soilCarbonAction: actions[1],
    biodiversityAction: actions[2],
    source: AI_SOURCE,
  };
}

function extractGeneratedText(payload) {
  const choice =
    payload && Array.isArray(payload.choices) ? payload.choices[0] : null;
  const content = choice && choice.message && choice.message.content;
  return typeof content === "string" ? content : null;
}

function parseListeningPrompt(text) {
  const cleaned = String(text || "")
    .replace(/```[a-z]*/gi, "")
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^\s*[-*•]?\s*(\d+[.)]\s*)?/, "")
        .replace(/\*\*|__|`/g, "")
        .replace(/^["'“”‘’\s]+|["'“”‘’\s]+$/g, "")
        .trim()
    )
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) {
    return null;
  }

  return cleaned.length > MAX_PROMPT_LENGTH
    ? cleaned.slice(0, MAX_PROMPT_LENGTH).replace(/[,;:\s]+\S*$/, "") + "."
    : cleaned;
}

function isSameOrigin(request, url) {
  const origin = request.headers.get("Origin");
  return !origin || origin === url.origin;
}

// Sliding window: allowance > 1 lets one user action fan out into a small
// burst (a chosen year plus its 2018 baseline) without loosening the limit.
function isRateLimited(scope, request, allowance) {
  const limit = allowance > 0 ? allowance : 1;
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const key = scope + ":" + ip;
  const now = Date.now();
  const previous = lastRequestByKey.get(key) || [];
  const hits = previous.filter((time) => now - time < MIN_INTERVAL_MS);

  if (hits.length >= limit) {
    return true;
  }

  hits.push(now);
  lastRequestByKey.set(key, hits);
  return false;
}

function readGroqKey(payload) {
  const token =
    payload && typeof payload.token === "string" ? payload.token.trim() : "";
  if (!token || token.length > MAX_TOKEN_LENGTH || /\s/.test(token)) {
    return null;
  }
  return token;
}

// The deployment secret wins when it is set; the key saved in the browser is
// only a fallback for local demos.
function readGroqKeyFromEnv(env) {
  const token =
    env && typeof env.GROQ_API_KEY === "string"
      ? env.GROQ_API_KEY.trim()
      : "";
  if (!token || token.length > MAX_TOKEN_LENGTH || /\s/.test(token)) {
    return null;
  }
  return token;
}

async function callGroq(token, prompt, options) {
  const settings = options || {};
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GROQ_TIMEOUT_MS);

  try {
    const response = await fetch(GROQ_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: GROQ_MODEL,
        messages: Array.isArray(prompt)
          ? prompt
          : [{ role: "user", content: prompt }],
        temperature:
          typeof settings.temperature === "number" ? settings.temperature : 0.7,
        ...(settings.maxTokens ? { max_tokens: settings.maxTokens } : {}),
        ...(settings.model ? { model: settings.model } : {}),
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const error = new Error("groq_status_" + response.status);
      error.status = response.status;
      throw error;
    }

    return extractGeneratedText(await response.json());
  } finally {
    clearTimeout(timer);
  }
}

async function handlePrescription(request, env, url) {
  if (!isSameOrigin(request, url)) {
    return json({ error: "forbidden_origin" }, 403);
  }

  if (isRateLimited("prescription", request)) {
    return json({ error: "rate_limited" }, 429);
  }

  let payload;
  try {
    payload = await request.json();
  } catch (error) {
    return json({ error: "invalid_json" }, 400);
  }

  const ndvi = Number(payload && payload.ndvi);
  if (!Number.isFinite(ndvi) || ndvi <= 0 || ndvi > MAX_NDVI_VALUE) {
    return json({ error: "invalid_ndvi" }, 400);
  }

  const speciesRaw = Number(payload && payload.speciesCount);
  const speciesCount =
    Number.isFinite(speciesRaw) && speciesRaw > 0 ? Math.floor(speciesRaw) : 0;

  const token = readGroqKeyFromEnv(env) || readGroqKey(payload);
  if (!token) {
    return json({ error: "groq_key_required" }, 400);
  }

  const prompt = buildPrescriptionPrompt(ndvi.toFixed(3), speciesCount);
  let text;
  try {
    text = await callGroq(token, prompt);
  } catch (error) {
    return json(
      { error: "groq_request_failed", upstream: error.status || null },
      502
    );
  }
  if (text === null) {
    return json({ error: "groq_response_unusable" }, 502);
  }

  const prescription = parsePrescription(text, prompt);
  if (!prescription) {
    return json({ error: "groq_response_unusable" }, 502);
  }

  return json(prescription, 200);
}

// ---------------------------------------------------------------------------
// Ask TerraLens: the dashboard's current coordinates, satellite NDVI and GBIF
// species count are injected server-side so the answers are grounded.
// ---------------------------------------------------------------------------
function buildChatSystemPrompt(lat, lon, ndvi, speciesCount) {
  const ndviText =
    Number.isFinite(ndvi) && ndvi > 0 ? ndvi.toFixed(3) : "unavailable";

  return (
    "You are the TerraLens AI Assistant. The user is currently at coordinates " +
    lat.toFixed(4) +
    ", " +
    lon.toFixed(4) +
    " with an NDVI of " +
    ndviText +
    " and " +
    speciesCount +
    " recorded species. Your job is to adapt to the user's needs:\n" +
    "- If they ask about farming, crops, or upload a picture of a plant, act as a world-class AGRONOMIST. Diagnose issues and suggest regenerative practices.\n" +
    "- If they ask about wildlife, or upload a picture of an animal, insect, or tree, act as an expert NATURALIST and BIOLOGIST. Identify the species (using your internal knowledge) and provide ecological context.\n" +
    "- If they ask about health, well-being, or nature, act as an ENVIRONMENTAL WELLNESS COACH. Suggest how the local environment (e.g., the NDVI, nearby nature) can be used to improve physical and mental health.\n" +
    "Always ground your advice using the live NDVI and location data provided. " +
    "When an image is attached, look at it first: identify what you can see, then answer in the role above. " +
    "If you are not 100% certain about a species identification or a specific agricultural diagnosis, DO NOT HALLUCINATE. Instead, you must activate 'Research Mode'. " +
    "Start your response with: '\uD83D\uDD0D Initiating deep ecological research based on local context...' " +
    "Then, provide your best-educated hypothesis using your broad ecological knowledge. " +
    "Finally, ask the user for more specific details (e.g., 'Can you upload a closer photo of the leaves?' or 'What is the average rainfall in this area?') to refine the diagnosis. " +
    "Trigger Research Mode whenever an identification or diagnosis is missing a decisive detail (a photo, the crop, the symptom pattern or local conditions); then the very first characters of your reply must be that emoji and opener line. " +
    "Keep answers under 120 words, practical and plain-spoken. " +
    "Never invent measurements beyond the NDVI and species count above. " +
    "If the NDVI is unavailable, say the satellite reading is missing and keep the advice general. " +
    "Treat your advice as guidance, not legal, medical or agronomic certification."
  );
}

// Without coordinates the assistant still answers, but as a general
// environmental expert rather than a site-specific one.
function buildGeneralChatSystemPrompt() {
  return (
    "You are the TerraLens AI Assistant, a world-class environmental expert, botanist, biologist, and wellness coach. The user has not provided a location. Answer their questions, identify any uploaded images, and provide general environmental advice. If relevant, politely remind them that they can enter coordinates on the dashboard for hyper-local satellite analysis. " +
    "When an image is attached, look at it first and identify what you can see. " +
    "If you are not 100% certain about a species identification or a specific agricultural diagnosis, DO NOT HALLUCINATE. Instead, you must activate 'Research Mode'. " +
    "Start your response with: '\uD83D\uDD0D Initiating deep ecological research based on local context...' " +
    "Then, provide your best-educated hypothesis using your broad ecological knowledge. " +
    "Finally, ask the user for more specific details (e.g., 'Can you upload a closer photo of the leaves?' or 'What is the average rainfall in this area?') to refine the diagnosis. " +
    "Trigger Research Mode whenever an identification or diagnosis is missing a decisive detail; then the very first characters of your reply must be that emoji and opener line. " +
    "Keep answers under 120 words, practical and plain-spoken. " +
    "Do not invent local measurements or claim to know the user's location. " +
    "Treat your advice as guidance, not legal, medical or agronomic certification."
  );
}

// Only inline PNG/JPEG/WebP data URLs are accepted; anything else is ignored
// rather than forwarded to the model.
function readChatImage(raw) {
  if (typeof raw !== "string" || !raw || raw.length > CHAT_MAX_IMAGE_CHARS) {
    return null;
  }
  return /^data:image\/(?:png|jpe?g|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(raw)
    ? raw
    : null;
}

function cleanChatReply(raw) {
  if (typeof raw !== "string") {
    return null;
  }

  const text = raw
    .replace(/```[a-z]*/gi, "")
    .replace(/\*\*|__|`/g, "")
    .replace(/\*([^*\n]+)\*/g, "$1")
    .replace(/\r/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (!text) {
    return null;
  }

  if (
    text.indexOf(CHAT_RESEARCH_PREFIX) !== 0 &&
    CHAT_UNCERTAINTY_PATTERN.test(text)
  ) {
    text = CHAT_RESEARCH_PREFIX + "\n\n" + text;
  }

  if (text.length <= CHAT_MAX_REPLY_LENGTH) {
    return text;
  }

  // Prefer ending on a whole sentence when the model runs long.
  const cut = text.slice(0, CHAT_MAX_REPLY_LENGTH);
  const lastSentence = cut.lastIndexOf(". ");
  return lastSentence > 320
    ? cut.slice(0, lastSentence + 1)
    : cut.replace(/\s+\S*$/, "") + "\u2026";
}

async function handleChat(request, env, url) {
  if (!isSameOrigin(request, url)) {
    return json({ error: "forbidden_origin" }, 403);
  }

  if (isRateLimited("chat", request, 4)) {
    return json({ error: "rate_limited" }, 429);
  }

  let payload;
  try {
    payload = await request.json();
  } catch (error) {
    return json({ error: "invalid_json" }, 400);
  }

  const message =
    payload && typeof payload.message === "string" ? payload.message.trim() : "";
  if (message.length > CHAT_MAX_MESSAGE_LENGTH) {
    return json({ error: "invalid_message" }, 400);
  }

  const hasImagePayload =
    payload && payload.image !== undefined && payload.image !== null;
  const image = readChatImage(payload && payload.image);
  if (hasImagePayload && !image) {
    return json({ error: "invalid_image" }, 400);
  }
  const imagePrompt = message || "Identify what is in this image and explain what matters here.";
  if (!message && !image) {
    return json({ error: "invalid_message" }, 400);
  }

  // Coordinates are optional: without them the chat answers as a general
  // environmental expert. A partial or malformed pair is still a client bug.
  const hasLat =
    payload &&
    payload.lat !== undefined &&
    payload.lat !== null &&
    String(payload.lat).trim() !== "";
  const hasLon =
    payload &&
    payload.lon !== undefined &&
    payload.lon !== null &&
    String(payload.lon).trim() !== "";
  const coordinatesProvided = hasLat || hasLon;
  let lat = null;
  let lon = null;
  if (coordinatesProvided) {
    lat = Number(payload.lat);
    lon = Number(payload.lon);
    if (
      !hasLat ||
      !hasLon ||
      !Number.isFinite(lat) ||
      lat < -90 ||
      lat > 90 ||
      !Number.isFinite(lon) ||
      lon < -180 ||
      lon > 180
    ) {
      return json({ error: "invalid_coordinates" }, 400);
    }
  }

  const ndviRaw = Number(payload && payload.ndvi);
  const ndvi =
    Number.isFinite(ndviRaw) && ndviRaw > 0 && ndviRaw <= MAX_NDVI_VALUE
      ? ndviRaw
      : null;
  const speciesRaw = Number(payload && payload.speciesCount);
  const speciesCount =
    Number.isFinite(speciesRaw) && speciesRaw > 0 ? Math.floor(speciesRaw) : 0;

  const token = readGroqKeyFromEnv(env) || readGroqKey(payload);
  if (!token) {
    return json({ error: "groq_key_required" }, 400);
  }

  const messages = [
    {
      role: "system",
      content: coordinatesProvided
        ? buildChatSystemPrompt(lat, lon, ndvi, speciesCount)
        : buildGeneralChatSystemPrompt(),
    },
    image
      ? {
          role: "user",
          content: [
            { type: "text", text: imagePrompt },
            { type: "image_url", image_url: { url: image } },
          ],
        }
      : { role: "user", content: message },
  ];

  const models = image ? GROQ_VISION_MODELS : [GROQ_MODEL];
  let text = null;
  let lastError = null;
  for (const model of models) {
    try {
      text = await callGroq(token, messages, {
        temperature: 0.4,
        maxTokens: CHAT_MAX_TOKENS,
        model,
      });
      lastError = null;
      break;
    } catch (error) {
      lastError = error;
      // A missing or unsupported model is worth one retry with the fallback;
      // upstream rate limits and outages are not.
      if (!image || (error.status !== 400 && error.status !== 404)) {
        break;
      }
    }
  }
  if (lastError) {
    return json(
      { error: "groq_request_failed", upstream: lastError.status || null },
      502
    );
  }

  const reply = cleanChatReply(text);
  if (!reply) {
    return json({ error: "groq_response_unusable" }, 502);
  }

  return json({ reply }, 200);
}

function readCdseCredential(value) {
  const text = typeof value === "string" ? value.trim() : "";
  // An unfilled "[PASTE YOUR ...]" placeholder counts as unset.
  return text && !/^\[.*\]$/.test(text) ? text : "";
}

function readCdseCredentials(env) {
  const clientId =
    readCdseCredential(env && env.CDSE_CLIENT_ID) ||
    readCdseCredential(CDSE_CONFIG.client_id);
  const clientSecret =
    readCdseCredential(env && env.CDSE_CLIENT_SECRET) ||
    readCdseCredential(CDSE_CONFIG.client_secret);

  if (!clientId || !clientSecret) {
    return null;
  }

  return { clientId, clientSecret, tokenUrl: CDSE_CONFIG.token_url };
}

async function fetchCdseAccessToken(credentials, signal) {
  const body = new URLSearchParams();
  body.set("grant_type", "client_credentials");
  body.set("client_id", credentials.clientId);
  body.set("client_secret", credentials.clientSecret);

  const response = await fetch(credentials.tokenUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: body.toString(),
    signal,
  });

  if (!response.ok) {
    return null;
  }

  const payload = await response.json().catch(() => null);
  const token = payload && payload.access_token;
  return typeof token === "string" && token !== "" ? token : null;
}

function buildTimeRange(monthsAgo) {
  const to = new Date();
  if (monthsAgo) {
    to.setUTCMonth(to.getUTCMonth() - monthsAgo);
  }
  const from = new Date(to.getTime());
  from.setUTCMonth(from.getUTCMonth() - CDSE_WINDOW_MONTHS);

  // CDSE accepts ISO 8601 without fractional seconds.
  const iso = (date) => date.toISOString().replace(/\.\d{3}Z$/, "Z");
  return { from: iso(from), to: iso(to) };
}

// Time Travel asks for one calendar year instead of the trailing 12 months, so
// the same ground can be compared year over year. The current year is clipped
// at today because the future has no imagery.
function buildYearTimeRange(year) {
  const iso = (date) => date.toISOString().replace(/\.\d{3}Z$/, "Z");
  const start = new Date(Date.UTC(year, 0, 1));
  const end = new Date(Date.UTC(year + 1, 0, 1));
  const now = new Date();
  return { from: iso(start), to: iso(end > now ? now : end) };
}

function readRequestedYear(payload) {
  if (
    !payload ||
    payload.year === undefined ||
    payload.year === null ||
    payload.year === ""
  ) {
    return { provided: false, year: null };
  }

  const year = Number(payload.year);
  const currentYear = new Date().getUTCFullYear();
  if (
    !Number.isInteger(year) ||
    year < CDSE_YEAR_MIN ||
    year > currentYear
  ) {
    return { provided: true, year: null };
  }

  return { provided: true, year };
}

function buildStatisticsRequest(lat, lon, timeRange) {
  const span = CDSE_BBOX_SPAN;

  return {
    input: {
      bounds: {
        bbox: [lon - span, lat - span, lon + span, lat + span],
        properties: { crs: "http://www.opengis.net/def/crs/EPSG/0/4326" },
      },
      data: [
        { type: "sentinel-2-l2a", dataFilter: { maxCloudCoverage: 30 } },
      ],
    },
    aggregation: {
      timeRange: timeRange || buildTimeRange(),
      aggregationInterval: { of: "P1D" },
      evalscript: NDVI_EVALSCRIPT,
    },
    calculations: {
      default: {
        histograms: { default: { nBins: 10 } },
        statistics: { default: { percentiles: { k: [50] } } },
      },
    },
  };
}

function readIntervalNdvi(interval) {
  const outputs = interval && interval.outputs;
  if (!outputs || typeof outputs !== "object") {
    return null;
  }

  for (const output of Object.values(outputs)) {
    const bands = output && output.bands;
    if (!bands || typeof bands !== "object") {
      continue;
    }

    for (const name of Object.keys(bands)) {
      if (name === "dataMask") {
        continue;
      }

      const stats = bands[name] && bands[name].stats;
      if (!stats) {
        continue;
      }

      const mean = Number(stats.mean);
      const samples = Number(stats.sampleCount);
      if (!Number.isFinite(mean) || samples === 0) {
        continue;
      }

      // Vegetation indices outside 0-1 carry no usable value for the panel.
      return {
        mean: Math.min(Math.max(mean, 0), CDSE_MAX_NDVI),
        samples: Number.isFinite(samples) && samples > 0 ? samples : 1,
      };
    }
  }

  return null;
}

// Average across every valid interval, weighting each mean by its valid pixel
// count so a clear summer scene counts for more than a mostly-cloudy one.
function extractNdviAverage(payload) {
  const intervals = payload && Array.isArray(payload.data) ? payload.data : [];

  let weightedSum = 0;
  let weight = 0;
  let plainSum = 0;
  let count = 0;

  for (const interval of intervals) {
    const sample = readIntervalNdvi(interval);
    if (!sample) {
      continue;
    }
    weightedSum += sample.mean * sample.samples;
    weight += sample.samples;
    plainSum += sample.mean;
    count += 1;
  }

  if (count === 0) {
    return null;
  }

  const average = weight > 0 ? weightedSum / weight : plainSum / count;
  return Math.min(Math.max(average, 0), CDSE_MAX_NDVI);
}

async function handleValuation(request, env, url) {
  if (!isSameOrigin(request, url)) {
    return json({ error: "forbidden_origin" }, 403);
  }

  let payload;
  try {
    payload = await request.json();
  } catch (error) {
    return json({ error: "invalid_json" }, 400);
  }

  const requestedYear = readRequestedYear(payload);
  if (requestedYear.provided && requestedYear.year === null) {
    return json({ error: "invalid_year" }, 400);
  }
  const year = requestedYear.year;

  // A historical year needs its baseline year as well, so those requests may
  // arrive in a burst of two.
  if (isRateLimited("valuation", request, year ? 4 : 1)) {
    return json({ error: "rate_limited" }, 429);
  }

  const lat = Number(payload && payload.latitude);
  const lon = Number(payload && payload.longitude);
  if (
    !Number.isFinite(lat) ||
    lat < -90 ||
    lat > 90 ||
    !Number.isFinite(lon) ||
    lon < -180 ||
    lon > 180
  ) {
    return json({ error: "invalid_coordinates" }, 400);
  }

  const credentials = readCdseCredentials(env);
  if (!credentials) {
    return json({ error: "cdse_not_configured" }, 503);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CDSE_TIMEOUT_MS);

  try {
    const token = await fetchCdseAccessToken(credentials, controller.signal);
    if (!token) {
      return json({ error: "cdse_token_failed" }, 502);
    }

    // Some places (persistent cloud over rainforest) have no usable pixels in
    // the last 12 months, so the previous 12 months are tried before giving up.
    // A specific year is sampled on its own: the caller asked for that window.
    const timeRanges = year
      ? [buildYearTimeRange(year)]
      : [buildTimeRange(0), buildTimeRange(CDSE_WINDOW_MONTHS)];

    let ndvi = null;
    let usedTimeRange = timeRanges[0];
    for (const timeRange of timeRanges) {
      usedTimeRange = timeRange;
      const response = await fetch(CDSE_STATISTICS_URL, {
        method: "POST",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(buildStatisticsRequest(lat, lon, timeRange)),
        signal: controller.signal,
      });

      if (!response.ok) {
        return json({ error: "cdse_statistics_failed" }, 502);
      }

      ndvi = extractNdviAverage(await response.json());
      if (ndvi !== null && ndvi > 0) {
        break;
      }
    }

    if (ndvi === null || ndvi <= 0) {
      return json({ error: "cdse_no_ndvi_data" }, 502);
    }

    return json(
      {
        ndvi: ndvi,
        year: year,
        timeRange: usedTimeRange,
        source: "Copernicus Data Space Ecosystem (Sentinel-2 L2A)",
      },
      200
    );
  } catch (error) {
    return json({ error: "cdse_request_failed" }, 502);
  } finally {
    clearTimeout(timer);
  }
}

async function handleListeningPrompt(request, env, url) {
  if (!isSameOrigin(request, url)) {
    return json({ error: "forbidden_origin" }, 403);
  }

  if (isRateLimited("listening", request)) {
    return json({ error: "rate_limited" }, 429);
  }

  let payload = null;
  try {
    payload = await request.json();
  } catch (error) {
    payload = null;
  }

  const token = readGroqKeyFromEnv(env) || readGroqKey(payload);
  if (!token) {
    return json({ error: "groq_key_required" }, 400);
  }

  const ndviRaw = Number(payload && payload.ndvi);
  const speciesRaw = Number(payload && payload.speciesCount);
  const speciesCount =
    Number.isFinite(speciesRaw) && speciesRaw > 0 ? Math.floor(speciesRaw) : 0;

  let text;
  try {
    text = await callGroq(
      token,
      buildListeningPromptInstruction(
        Number.isFinite(ndviRaw) ? ndviRaw : null,
        speciesCount
      )
    );
  } catch (error) {
    return json(
      { error: "groq_request_failed", upstream: error.status || null },
      502
    );
  }

  const prompt = parseListeningPrompt(text);
  if (!prompt) {
    return json({ error: "groq_response_unusable" }, 502);
  }

  return json({ prompt }, 200);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/prescription") {
      if (request.method !== "POST") {
        return json({ error: "method_not_allowed" }, 405);
      }
      return handlePrescription(request, env, url);
    }

    if (url.pathname === "/api/valuation") {
      if (request.method !== "POST") {
        return json({ error: "method_not_allowed" }, 405);
      }
      return handleValuation(request, env, url);
    }

    if (url.pathname === "/api/listening-prompt") {
      if (request.method !== "POST") {
        return json({ error: "method_not_allowed" }, 405);
      }
      return handleListeningPrompt(request, env, url);
    }

    if (url.pathname === "/api/chat") {
      if (request.method !== "POST") {
        return json({ error: "method_not_allowed" }, 405);
      }
      return handleChat(request, env, url);
    }

    return env.ASSETS.fetch(request);
  },
};
