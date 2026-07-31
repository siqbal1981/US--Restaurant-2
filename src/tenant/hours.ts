export interface HoursTenant {
  timezone: string;
  openHour: number;
  closeHour: number;
}

function localHour(timezone: string, now: Date): number {
  const formatted = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour: "numeric",
    hour12: false,
  }).format(now);
  const hour = parseInt(formatted, 10);
  return hour === 24 ? 0 : hour;
}

/** Open iff openHour <= local hour < closeHour. Overnight windows (close < open) supported. */
export function isOpen(tenant: HoursTenant, now: Date = new Date()): boolean {
  const hour = localHour(tenant.timezone, now);
  const { openHour, closeHour } = tenant;

  if (openHour === closeHour) return true;

  if (openHour < closeHour) {
    return hour >= openHour && hour < closeHour;
  }

  return hour >= openHour || hour < closeHour;
}
