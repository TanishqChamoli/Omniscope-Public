/**
 * Common aircraft type codes to friendly names.
 * Covers the top ~60 most commonly seen types in ADS-B data.
 * Fallback: display the raw ICAO type designator code.
 */
export const AIRCRAFT_TYPE_NAMES: Record<string, string> = {
  // Boeing narrowbody
  B731: 'Boeing 737-100',
  B732: 'Boeing 737-200',
  B733: 'Boeing 737-300',
  B734: 'Boeing 737-400',
  B735: 'Boeing 737-500',
  B736: 'Boeing 737-600',
  B737: 'Boeing 737-700',
  B738: 'Boeing 737-800',
  B739: 'Boeing 737-900',
  B37M: 'Boeing 737 MAX 8',
  B38M: 'Boeing 737 MAX 8',
  B39M: 'Boeing 737 MAX 9',
  B3XM: 'Boeing 737 MAX 10',

  // Boeing widebody
  B744: 'Boeing 747-400',
  B748: 'Boeing 747-8',
  B752: 'Boeing 757-200',
  B753: 'Boeing 757-300',
  B762: 'Boeing 767-200',
  B763: 'Boeing 767-300',
  B764: 'Boeing 767-400',
  B772: 'Boeing 777-200',
  B77L: 'Boeing 777-200LR',
  B77W: 'Boeing 777-300ER',
  B778: 'Boeing 777-8',
  B779: 'Boeing 777-9',
  B788: 'Boeing 787-8',
  B789: 'Boeing 787-9',
  B78X: 'Boeing 787-10',

  // Airbus narrowbody
  A318: 'Airbus A318',
  A319: 'Airbus A319',
  A320: 'Airbus A320',
  A321: 'Airbus A321',
  A19N: 'Airbus A319neo',
  A20N: 'Airbus A320neo',
  A21N: 'Airbus A321neo',

  // Airbus widebody
  A332: 'Airbus A330-200',
  A333: 'Airbus A330-300',
  A338: 'Airbus A330-800neo',
  A339: 'Airbus A330-900neo',
  A342: 'Airbus A340-200',
  A343: 'Airbus A340-300',
  A345: 'Airbus A340-500',
  A346: 'Airbus A340-600',
  A359: 'Airbus A350-900',
  A35K: 'Airbus A350-1000',
  A388: 'Airbus A380-800',

  // Regional / Turboprops
  E170: 'Embraer E170',
  E175: 'Embraer E175',
  E190: 'Embraer E190',
  E195: 'Embraer E195',
  E290: 'Embraer E190-E2',
  E295: 'Embraer E195-E2',
  CRJ2: 'Bombardier CRJ-200',
  CRJ7: 'Bombardier CRJ-700',
  CRJ9: 'Bombardier CRJ-900',
  CRJX: 'Bombardier CRJ-1000',
  DH8D: 'De Havilland Dash 8 Q400',
  AT72: 'ATR 72',
  AT76: 'ATR 72-600',

  // Military transport / tankers
  C130: 'Lockheed C-130 Hercules',
  C30J: 'Lockheed C-130J Super Hercules',
  C17: 'Boeing C-17 Globemaster III',
  K35R: 'Boeing KC-135 Stratotanker',
  KC10: 'McDonnell Douglas KC-10 Extender',
  KC46: 'Boeing KC-46 Pegasus',
  C5M: 'Lockheed C-5M Super Galaxy',
  E3CF: 'Boeing E-3 Sentry (AWACS)',
  E6B: 'Boeing E-6B Mercury',

  // Military fighters / bombers
  F16: 'General Dynamics F-16 Fighting Falcon',
  F15: 'McDonnell Douglas F-15 Eagle',
  F18H: 'Boeing F/A-18E/F Super Hornet',
  F35: 'Lockheed Martin F-35 Lightning II',
  B1: 'Rockwell B-1 Lancer',
  B52: 'Boeing B-52 Stratofortress',
  A10: 'Fairchild Republic A-10 Thunderbolt II',
  V22: 'Bell Boeing V-22 Osprey',
  EUFI: 'Eurofighter Typhoon',

  // Business jets
  GLF5: 'Gulfstream G550',
  GLF6: 'Gulfstream G650',
  GL7T: 'Gulfstream G700',
  CL35: 'Bombardier Challenger 350',
  C68A: 'Cessna Citation Latitude',
  LJ45: 'Learjet 45',
  FA7X: 'Dassault Falcon 7X',
  GA6C: 'Gulfstream G600',

  // Helicopters
  EC35: 'Airbus EC135',
  EC45: 'Airbus EC145',
  S92: 'Sikorsky S-92',
  B06: 'Bell 206',
  B412: 'Bell 412',
  H60: 'Sikorsky UH-60 Black Hawk',

  // Other common
  C172: 'Cessna 172 Skyhawk',
  C208: 'Cessna 208 Caravan',
  PC12: 'Pilatus PC-12',
  TBM9: 'Daher TBM 930/960',
};

/**
 * Look up the friendly name for an aircraft type code.
 * Returns the raw code if no match is found.
 */
export function getAircraftTypeName(code: string | null): string | null {
  if (!code) return null;
  return AIRCRAFT_TYPE_NAMES[code.toUpperCase()] ?? code;
}
