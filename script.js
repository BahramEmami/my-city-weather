"use strict";

// Keep the API fields and their validation in sync.
const currentFields = [
  "temperature_2m", "apparent_temperature", "relative_humidity_2m",
  "wind_speed_10m", "weather_code", "is_day"
];
const dailyFields = [
  "weather_code", "temperature_2m_max", "temperature_2m_min",
  "precipitation_probability_max"
];
const weatherGroups = [
  [[0], "صاف", "clear"],
  [[1, 2], "کمی ابری", "partly"],
  [[3], "ابری", "cloud"],
  [[45, 48], "مه", "fog"],
  [[51, 53, 55, 56, 57], "نم‌نم باران", "drizzle"],
  [[61, 63, 65, 66, 67], "باران", "rain"],
  [[71, 73, 75, 77], "برف", "snow"],
  [[80, 81, 82], "رگبار باران", "showers"],
  [[85, 86], "رگبار برف", "snow-showers"],
  [[95, 96, 99], "رعد و برق", "thunder"]
];
const cacheDuration = 30 * 60 * 1000;
const storagePrefix = "my-city-weather:";
const numbers = new Intl.NumberFormat("fa-IR", { maximumFractionDigits: 1 });
const coordinates = new Intl.NumberFormat("fa-IR", { maximumFractionDigits: 20 });
const percent = new Intl.NumberFormat("fa-IR", { style: "percent", maximumFractionDigits: 1 });
const weekdays = new Intl.DateTimeFormat("fa-IR", { weekday: "long", timeZone: "UTC" });
const dates = new Intl.DateTimeFormat("fa-IR", { dateStyle: "long", timeZone: "UTC" });
const countryNames = new Intl.DisplayNames("fa-IR", { type: "region", fallback: "none" });
const form = document.querySelector("#search-form");
const queryInput = document.querySelector("#city-query");
const searchButton = document.querySelector("#submit");
const message = document.querySelector("#message");
const results = document.querySelector("#results");
const resultsList = document.querySelector("#results-list");
const recentSection = document.querySelector("#recent");
const recentList = document.querySelector("#recent-list");
const weather = document.querySelector("#weather");
const currentCard = document.querySelector("#current");
const cityTitle = document.querySelector("#current-title");
const forecastList = document.querySelector("#forecast-list");
const dayTemplate = document.querySelector("#day-template");
const units = document.querySelector(".units");

let pending = false;
let displayedData = null;
let unit = readStorage("unit") === "F" ? "F" : "C";
let recentCities = [];
const savedCities = readStorage("recent");
if (Array.isArray(savedCities)) {
  const seen = new Set();
  for (const city of savedCities) {
    if (!validCity(city) || seen.has(cityKey(city))) continue;
    seen.add(cityKey(city));
    recentCities.push(city);
    if (recentCities.length === 5) break;
  }
}

// Read namespaced JSON and allow the page to work without persistent storage.
function readStorage(key) {
  try {
    return JSON.parse(localStorage.getItem(storagePrefix + key));
  } catch {
    return null;
  }
}

// Storage failures must not interrupt the current weather display.
function writeStorage(key, value) {
  try {
    localStorage.setItem(storagePrefix + key, JSON.stringify(value));
  } catch {
    // The current unit, history, and weather can still be used on this page.
  }
}

// Coordinates identify a city independently of its localized name.
function cityKey(city) {
  return `${city.latitude},${city.longitude}`;
}

// Reject missing names and unusable coordinates from the API or saved history.
function validCity(city) {
  return typeof city?.name === "string" && city.name.trim() !== ""
    && Number.isFinite(city.latitude) && Math.abs(city.latitude) <= 90
    && Number.isFinite(city.longitude) && Math.abs(city.longitude) <= 180;
}

// Resolve a Persian country name when the geocoder supplies a country code.
function countryLabel(city) {
  if (typeof city.country_code === "string" && /^[A-Z]{2}$/.test(city.country_code)) {
    const localized = countryNames.of(city.country_code);
    if (localized) return localized;
  }
  return typeof city.country === "string" && city.country.trim()
    ? city.country : "کشور نامشخص";
}

// Keep the regional field visible even when the API omits it.
function regionLabel(city) {
  return typeof city.admin1 === "string" && city.admin1.trim()
    ? city.admin1 : "استان یا منطقه نامشخص";
}

// Interpret the API's calendar date without shifting it into the browser's timezone.
function calendarDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
    ? date : null;
}

// Ensure both cached and fresh payloads have all seven aligned forecast rows.
function validForecast(data) {
  const current = data?.current;
  const daily = data?.daily;
  if (!current || !daily || ![0, 1].includes(current.is_day)) return false;
  for (const field of currentFields) {
    if (!Number.isFinite(current[field])) return false;
  }
  for (const field of dailyFields) {
    const values = daily[field];
    if (!Array.isArray(values) || values.length !== 7) return false;
    for (const value of values) {
      // Open-Meteo may report unavailable precipitation probabilities as null.
      if (!Number.isFinite(value) && !(field === "precipitation_probability_max" && value === null)) {
        return false;
      }
    }
  }
  if (!Array.isArray(daily.time) || daily.time.length !== 7) return false;
  for (const value of daily.time) {
    if (!calendarDate(value)) return false;
  }
  return true;
}

// Convert elapsed time to whole minutes for the retrieval label.
function minutesOld(retrievedAt) {
  return Math.floor((Date.now() - retrievedAt) / 60000);
}

// Find the shared wording and icon for both weather views.
function weatherCondition(code, night = false) {
  for (const [codes, label, icon] of weatherGroups) {
    if (codes.includes(code)) return { label, icon: night && code === 0 ? "moon" : icon };
  }
  return { label: "نامشخص", icon: "unknown" };
}

// Format original Celsius readings in the active display unit.
function temperatureLabel(celsius) {
  const value = unit === "F" ? celsius * 9 / 5 + 32 : celsius;
  return `${numbers.format(value)}°${unit}`;
}

// Update all temperature readings in place without re-fetching or rounding stored values.
function renderTemperatures() {
  if (!displayedData) return;
  const { current, daily } = displayedData;
  document.querySelector("#temperature").textContent = temperatureLabel(current.temperature_2m);
  document.querySelector("#apparent").textContent = temperatureLabel(current.apparent_temperature);
  for (const [index, card] of Array.from(forecastList.children).entries()) {
    card.querySelector(".maximum").textContent = temperatureLabel(daily.temperature_2m_max[index]);
    card.querySelector(".minimum").textContent = temperatureLabel(daily.temperature_2m_min[index]);
  }
}

// Display the current conditions, forecast, and provenance of the selected city's data.
function renderWeather(city, entry, source) {
  const { data, retrievedAt } = entry;
  const { current, daily } = data;
  displayedData = data;
  const night = current.is_day === 0;
  const condition = weatherCondition(current.weather_code, night);
  currentCard.classList.toggle("night", night);
  document.querySelector("#city-name").textContent = city.name;
  document.querySelector("#country").textContent = countryLabel(city);
  document.querySelector("#description").textContent = condition.label;
  document.querySelector("#current-icon").setAttribute("href", "#icon-" + condition.icon);
  document.querySelector("#humidity").textContent = percent.format(current.relative_humidity_2m / 100);
  document.querySelector("#wind").textContent = numbers.format(current.wind_speed_10m) + " کیلومتر بر ساعت";

  const age = document.querySelector("#data-age");
  const sourceLabel = {
    fresh: "داده‌های به‌روز", cache: "داده از حافظهٔ موقت", stale: "داده‌ی قدیمی"
  };
  age.classList.toggle("stale", source === "stale");
  age.textContent = `${sourceLabel[source]} · دریافت‌شده ${numbers.format(minutesOld(retrievedAt))} دقیقه پیش`;

  forecastList.replaceChildren();
  for (const [index, isoDate] of daily.time.entries()) {
    const card = dayTemplate.content.cloneNode(true);
    const date = calendarDate(isoDate);
    const time = card.querySelector("time");
    time.dateTime = isoDate;
    time.textContent = index === 0 ? "امروز" : weekdays.format(date);
    time.title = dates.format(date);
    const dailyCondition = weatherCondition(daily.weather_code[index]);
    card.querySelector("svg").setAttribute("aria-label", dailyCondition.label);
    card.querySelector(".day-description").textContent = dailyCondition.label;
    card.querySelector("use").setAttribute("href", "#icon-" + dailyCondition.icon);
    const probability = daily.precipitation_probability_max[index];
    card.querySelector(".precipitation").textContent =
      probability === null ? "نامشخص" : percent.format(probability / 100);
    forecastList.append(card);
  }
  renderTemperatures();
  document.querySelector("#empty").hidden = true;
  weather.hidden = false;
}

// Write Persian feedback into the page's live status region.
function showMessage(text, error = false) {
  message.classList.toggle("error", error);
  message.textContent = text;
}

// Lock controls that start requests and let the loading message reflect the current step.
function setPending(active) {
  pending = active;
  searchButton.disabled = active;
  for (const button of document.querySelectorAll(".recent button, .results button")) {
    button.disabled = active;
  }
}

// Run one search or city selection at a time and always unlock the controls.
async function runRequest(action) {
  if (pending) return;
  setPending(true);
  let nextFocus;
  try {
    nextFocus = await action();
  } finally {
    setPending(false);
  }
  if (nextFocus && (document.activeElement === document.body || form.contains(document.activeElement))) {
    nextFocus.focus({ preventScroll: true });
  }
}

// Issue a request with encoded parameters and a finite time limit.
async function fetchJSON(endpoint, params) {
  const url = new URL(endpoint);
  url.search = new URLSearchParams(params);
  const response = await fetch(url, { signal: AbortSignal.timeout(15000), cache: "no-store" });
  if (!response.ok) throw new Error("Unsuccessful HTTP response");
  return await response.json();
}

// Build a city button, isolating names that use a different text direction.
function cityButton(city, name, details = "") {
  const button = document.createElement("button");
  button.type = "button";
  button.disabled = pending;
  const title = document.createElement("bdi");
  title.textContent = name;
  button.append(title);
  if (details) {
    const subtitle = document.createElement("small");
    subtitle.dir = "auto";
    subtitle.textContent = details;
    button.append(subtitle);
  }
  // Start weather retrieval with the saved coordinates for this button.
  button.addEventListener("click", async () => {
    // Clear previous geocoding choices when the user explicitly selects a city.
    await runRequest(async () => {
      results.hidden = true;
      return await loadWeather(city);
    });
  });
  return button;
}

// Show the five newest city buttons and add context when names collide.
function renderRecent() {
  recentList.replaceChildren();
  for (const city of recentCities) {
    let name = city.name;
    const matches = [];
    for (const candidate of recentCities) {
      if (candidate.name === city.name) matches.push(candidate);
    }
    if (matches.length > 1) {
      name += ` · ${regionLabel(city)}، ${countryLabel(city)}`;
      for (const other of matches) {
        if (other !== city && regionLabel(other) === regionLabel(city) && countryLabel(other) === countryLabel(city)) {
          name += ` (${coordinates.format(city.latitude)}، ${coordinates.format(city.longitude)})`;
          break;
        }
      }
    }
    recentList.append(cityButton(city, name));
  }
  recentSection.hidden = recentCities.length === 0;
}

// Move the viewed city to the front, deduplicating by coordinates.
function rememberCity(city) {
  const key = cityKey(city);
  const revised = [city];
  for (const previous of recentCities) {
    if (cityKey(previous) !== key && revised.length < 5) revised.push(previous);
  }
  recentCities = revised;
  writeStorage("recent", recentCities);
  renderRecent();
}

// Use a fresh cache entry first and fall back to older data for this city if retrieval fails.
async function loadWeather(city) {
  showMessage("در حال دریافت وضعیت هوا…");
  const key = "forecast:" + cityKey(city);
  const saved = readStorage(key);
  const cached = Number.isFinite(saved?.retrievedAt) && saved.retrievedAt > 0
    && saved.retrievedAt <= Date.now() && validForecast(saved.data) ? saved : null;
  let entry = cached;
  let source = "cache";

  if (!cached || Date.now() - cached.retrievedAt >= cacheDuration) {
    try {
      const data = await fetchJSON("https://api.open-meteo.com/v1/forecast", {
        latitude: city.latitude,
        longitude: city.longitude,
        current: currentFields.join(","),
        daily: dailyFields.join(","),
        timezone: "auto",
        forecast_days: "7"
      });
      if (!validForecast(data)) throw new Error("Invalid forecast");
      entry = { data, retrievedAt: Date.now() };
      writeStorage(key, entry);
      source = "fresh";
    } catch {
      const reason = "دریافت وضعیت هوا ممکن نشد.";
      if (!cached) {
        // Clear the previous weather so it cannot be mistaken for this city's forecast.
        weather.hidden = true;
        displayedData = null;
        showMessage(reason + " اتصال اینترنت را بررسی کنید و دوباره تلاش کنید.", true);
        return null;
      }
      showMessage(reason + " آخرین داده‌های ذخیره‌شده برای این شهر نمایش داده می‌شود.", true);
      source = "stale";
    }
  }

  if (source !== "stale") showMessage("");
  renderWeather(city, entry, source);
  rememberCity(city);
  return cityTitle;
}

// Read geocoding results and ask for an explicit choice when several cities match.
async function searchCities(query) {
  showMessage("در حال جست‌وجوی شهر…");
  let cities;
  try {
    const data = await fetchJSON("https://geocoding-api.open-meteo.com/v1/search", {
      name: query, count: "5", language: "fa"
    });
    if (!data || typeof data !== "object" || Array.isArray(data) || data.error
      || ("results" in data && !Array.isArray(data.results))) {
      throw new Error("Invalid geocoding response");
    }
    cities = data.results ?? [];
    for (const city of cities) {
      if (!validCity(city)) throw new Error("Invalid city");
    }
  } catch {
    showMessage("جست‌وجوی شهر ممکن نشد. اتصال اینترنت را بررسی کنید و دوباره تلاش کنید.", true);
    return null;
  }

  if (cities.length === 0) {
    showMessage("شهری با این نام پیدا نشد");
    return null;
  }
  if (cities.length === 1) return await loadWeather(cities[0]);

  resultsList.replaceChildren();
  for (const city of cities) {
    const row = document.createElement("li");
    row.append(cityButton(city, city.name, `${regionLabel(city)}، ${countryLabel(city)}`));
    resultsList.append(row);
  }
  results.hidden = false;
  showMessage(`${numbers.format(cities.length)} نتیجه پیدا شد.`);
  return resultsList.querySelector("button");
}

// Share submission handling between Enter and the search button.
async function submitSearch(event) {
  event.preventDefault();
  if (pending) return;
  results.hidden = true;
  const query = queryInput.value.trim();
  if (!query) {
    queryInput.setAttribute("aria-invalid", "true");
    showMessage("لطفاً نام شهر را وارد کنید.", true);
    queryInput.focus();
    return;
  }
  queryInput.removeAttribute("aria-invalid");
  // Use the trimmed query even if the input changes during loading.
  await runRequest(async () => {
    return await searchCities(query);
  });
}

// Clear the field's invalid state when the user starts correcting it.
function clearValidation() {
  if (!queryInput.hasAttribute("aria-invalid")) return;
  queryInput.removeAttribute("aria-invalid");
  showMessage("");
}

// Save the radio selection and immediately update the visible readings.
function changeUnit(event) {
  unit = event.target.value;
  writeStorage("unit", unit);
  renderTemperatures();
}

form.addEventListener("submit", submitSearch);
queryInput.addEventListener("input", clearValidation);
units.addEventListener("change", changeUnit);
units.querySelector(`[value="${unit}"]`).checked = true;
renderRecent();
