// Gregorian computus (Meeus/Jones/Butcher). Result counts days from March 1 (day 1).
function easterMarchDay(year: number): number {
  const century = Math.floor(year / 100);
  const withinCentury = year % 100;
  const golden = year % 19;
  const correction = Math.floor((century - Math.floor((century + 8) / 25) + 1) / 3);
  const epact = (19 * golden + century - Math.floor(century / 4) - correction + 15) % 30;
  const weekday = (32 + 2 * (century % 4) + 2 * Math.floor(withinCentury / 4) - epact - withinCentury % 4) % 7;
  const exception = Math.floor((golden + 11 * epact + 22 * weekday) / 451);
  return 22 + epact + weekday - 7 * exception;
}

type RangeLogo = "christmas" | "new-year" | "halloween" | "easter" | "heart" | "mimosa";

function seasonalRange(date: Date): RangeLogo | null {
  const month = date.getMonth() + 1;
  const day = date.getDate();
  if (month === 2 && day >= 8 && day <= 14) return "heart";
  if (month === 3 && day >= 5 && day <= 8) return "mimosa";
  if (month === 12 && day >= 15 && day <= 26) return "christmas";
  if ((month === 12 && day >= 27) || (month === 1 && day === 1)) return "new-year";
  if (month === 10 && day >= 15) return "halloween";
  if (month === 3 || month === 4) {
    const daysUntilEaster = easterMarchDay(date.getFullYear()) - (day + (month === 4 ? 31 : 0));
    if (daysUntilEaster >= 0 && daysUntilEaster <= 14) return "easter";
  }
  return null;
}

export function seasonalLogo(date: Date, rangeForDate = seasonalRange): RangeLogo | "birthday" | "candle" | "sysadmin" | "programmer" | null {
  const month = date.getMonth() + 1;
  const day = date.getDate();
  if (month === 2 && day === 13 && date.getFullYear() >= 2026) return "birthday";
  if (month === 6 && day === 6) return "candle";
  if (month === 7 && day + 7 > 31 && date.getDay() === 5) return "sysadmin";
  // Normalize January 256 as a local calendar date, not 255 elapsed 24-hour days.
  if (month === 9 && day === new Date(date.getFullYear(), 0, 256).getDate()) return "programmer";
  return rangeForDate(date);
}
