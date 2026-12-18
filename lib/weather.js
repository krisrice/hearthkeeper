// Open-Meteo: free, no API key.
export async function fetchWeather({ lat, lon, place }, units) {
  const imp = units === 'imperial';
  const hourlyVars = 'temperature_2m,precipitation_probability,weather_code';
  const currentVars = [
    'temperature_2m', 'relative_humidity_2m', 'apparent_temperature', 'is_day', 'precipitation',
    'weather_code', 'cloud_cover', 'pressure_msl', 'wind_speed_10m', 'wind_direction_10m',
    'wind_gusts_10m', 'uv_index', 'visibility',
  ].join(',');
  const dailyVars = [
    'weather_code', 'temperature_2m_max', 'temperature_2m_min', 'precipitation_probability_max',
    'precipitation_sum', 'sunrise', 'sunset', 'uv_index_max', 'wind_speed_10m_max',
  ].join(',');
  const q = new URLSearchParams({
    latitude: lat, longitude: lon, current: currentVars, hourly: hourlyVars, daily: dailyVars,
    timezone: 'auto', forecast_days: '7', forecast_hours: '24',
    ...(imp ? { temperature_unit: 'fahrenheit', wind_speed_unit: 'mph', precipitation_unit: 'inch' } : {}),
  });
  const res = await fetch(`https://api.open-meteo.com/v1/forecast?${q}`, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
  const j = await res.json();
  const c = j.current;
  return {
    source: 'open-meteo',
    place,
    units: imp ? { temp: '°F', wind: 'mph', precip: 'in', vis: 'mi' } : { temp: '°C', wind: 'km/h', precip: 'mm', vis: 'km' },
    current: {
      temp: c.temperature_2m, feels: c.apparent_temperature, humidity: c.relative_humidity_2m,
      isDay: !!c.is_day, precip: c.precipitation, code: c.weather_code, cloud: c.cloud_cover,
      pressure: c.pressure_msl, wind: c.wind_speed_10m, windDir: c.wind_direction_10m,
      gust: c.wind_gusts_10m, uv: c.uv_index,
      visibility: c.visibility == null ? null : imp ? c.visibility / 1609.34 : c.visibility / 1000,
    },
    hourly: j.hourly.time.map((t, i) => ({
      time: t, temp: j.hourly.temperature_2m[i], pop: j.hourly.precipitation_probability[i], code: j.hourly.weather_code[i],
    })),
    daily: j.daily.time.map((t, i) => ({
      date: t, code: j.daily.weather_code[i], hi: j.daily.temperature_2m_max[i], lo: j.daily.temperature_2m_min[i],
      pop: j.daily.precipitation_probability_max[i], precip: j.daily.precipitation_sum[i],
      sunrise: j.daily.sunrise[i], sunset: j.daily.sunset[i], uv: j.daily.uv_index_max[i], wind: j.daily.wind_speed_10m_max[i],
    })),
  };
}
