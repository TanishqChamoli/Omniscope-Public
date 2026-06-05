import { useState, useCallback, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Navigation, MapPin } from 'lucide-react';
import { useFlyTo } from '@/components/camera/useFlyTo';

interface CityPreset {
  name: string;
  lat: number;
  lon: number;
  height: number;
}

const CITY_PRESETS: CityPreset[] = [
  { name: 'New York',    lat: 40.7128,  lon:  -74.006,  height: 80_000 },
  { name: 'London',      lat: 51.5074,  lon:   -0.1278, height: 60_000 },
  { name: 'Tokyo',       lat: 35.6762,  lon:  139.6503, height: 60_000 },
  { name: 'Dubai',       lat: 25.2048,  lon:   55.2708, height: 60_000 },
  { name: 'Paris',       lat: 48.8566,  lon:    2.3522, height: 60_000 },
  { name: 'Singapore',   lat:  1.3521,  lon:  103.8198, height: 60_000 },
  { name: 'Sydney',      lat: -33.8688, lon:  151.2093, height: 80_000 },
  { name: 'São Paulo',   lat: -23.5505, lon:  -46.6333, height: 80_000 },
  { name: 'Cairo',       lat: 30.0444,  lon:   31.2357, height: 60_000 },
  { name: 'Mumbai',      lat: 19.076,   lon:   72.8777, height: 60_000 },
  { name: 'Los Angeles', lat: 34.0522,  lon: -118.2437, height: 60_000 },
  { name: 'Berlin',      lat: 52.52,    lon:   13.405,  height: 60_000 },
  { name: 'Moscow',      lat: 55.7558,  lon:   37.6173, height: 80_000 },
  { name: 'Beijing',     lat: 39.9042,  lon:  116.4074, height: 80_000 },
  { name: 'Seoul',       lat: 37.5665,  lon:  126.978,  height: 60_000 },
];

/** Parse "lat, lon" or "lat lon" strings. Returns null if unparseable or out of range. */
export function parseCoordsString(input: string): { lat: number; lon: number } | null {
  const cleaned = input.trim().replace(/,/, ' ');
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length !== 2) return null;
  const [latStr, lonStr] = parts;
  if (!latStr || !lonStr) return null;
  const lat = parseFloat(latStr);
  const lon = parseFloat(lonStr);
  if (isNaN(lat) || isNaN(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  return { lat, lon };
}

/** Find city presets that prefix-match the query (case-insensitive). */
export function matchCities(query: string, limit = 5): CityPreset[] {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  return CITY_PRESETS.filter((c) => c.name.toLowerCase().includes(q)).slice(0, limit);
}

interface FlyToSearchProps {
  /** Called after a successful fly-to (e.g. so the palette can close). */
  onFly?: () => void;
  /** Controlled value (used when embedded inside CommandPalette). */
  value?: string;
  onChange?: (v: string) => void;
  autoFocus?: boolean;
  placeholder?: string;
  /** Hide the input row when embedded (CommandPalette owns the input). */
  inputHidden?: boolean;
}

/**
 * Location search / fly-to component.
 *
 * Supports two input modes — no geocoding API required:
 * 1. **Coordinate string** — `"lat, lon"` or `"lat lon"` (e.g. `"35.6, 139.7"`)
 * 2. **Named city** — prefix-matched against a built-in list of major cities
 *
 * After resolving a destination the component dispatches
 * `omniscope:flyToCoords` via `useFlyTo` and calls `onFly()` if provided.
 */
export function FlyToSearch({
  onFly,
  value: valueProp,
  onChange: onChangeProp,
  autoFocus = false,
  placeholder = 'lat, lon  or  city name…',
  inputHidden = false,
}: FlyToSearchProps) {
  const [internalValue, setInternalValue] = useState('');
  const flyTo = useFlyTo();

  const value = valueProp !== undefined ? valueProp : internalValue;
  const onChange = onChangeProp ?? setInternalValue;

  const cities = matchCities(value);
  const coordMatch = parseCoordsString(value);

  const fly = useCallback(
    (lat: number, lon: number, height = 200_000) => {
      flyTo({ longitude: lon, latitude: lat, height, pitch: -45 });
      onFly?.();
    },
    [flyTo, onFly],
  );

  const handleSubmit = useCallback(() => {
    if (coordMatch) {
      fly(coordMatch.lat, coordMatch.lon);
      return;
    }
    const exact = CITY_PRESETS.find(
      (c) => c.name.toLowerCase() === value.trim().toLowerCase(),
    );
    if (exact) fly(exact.lat, exact.lon, exact.height);
  }, [coordMatch, value, fly]);

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleSubmit();
    }
  };

  return (
    <div>
      {!inputHidden && (
        <div className="flex items-center gap-2 border-b border-[--border-subtle] px-3 py-2">
          <Navigation size={13} className="shrink-0 text-[--accent-cyan]" />
          <input
            type="text"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            autoFocus={autoFocus}
            className="flex-1 bg-transparent font-mono text-xs text-[--text-primary] placeholder:text-[--text-muted]/50 focus:outline-none"
            aria-label="Fly to location"
          />
          {value.trim() && (
            <button
              onClick={handleSubmit}
              className="flex shrink-0 items-center rounded border border-[--accent-cyan]/40 px-2 py-0.5 font-mono text-[10px] text-[--accent-cyan] transition-colors hover:border-[--accent-cyan] hover:bg-[--accent-cyan]/10"
            >
              GO
            </button>
          )}
        </div>
      )}

      {/* City suggestions */}
      {cities.length > 0 && (
        <div className="px-1 py-1">
          {cities.map((city) => (
            <button
              key={city.name}
              onClick={() => fly(city.lat, city.lon, city.height)}
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left font-mono text-xs text-[--text-muted] transition-colors hover:bg-[--accent-cyan]/10 hover:text-[--text-primary]"
            >
              <MapPin size={11} className="shrink-0 text-[--accent-cyan]/60" />
              {city.name}
              <span className="ml-auto text-[10px] opacity-40">
                {city.lat.toFixed(1)}, {city.lon.toFixed(1)}
              </span>
            </button>
          ))}
        </div>
      )}

      {/* Coord fly-to suggestion */}
      {coordMatch && cities.length === 0 && (
        <div className="px-1 py-1">
          <button
            onClick={() => fly(coordMatch.lat, coordMatch.lon)}
            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left font-mono text-xs text-[--accent-cyan] transition-colors hover:bg-[--accent-cyan]/10"
          >
            <Navigation size={11} className="shrink-0 opacity-60" />
            Fly to {coordMatch.lat.toFixed(4)}, {coordMatch.lon.toFixed(4)}
          </button>
        </div>
      )}
    </div>
  );
}
