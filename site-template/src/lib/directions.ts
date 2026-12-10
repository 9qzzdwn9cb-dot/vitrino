/** Liens d'itinéraire vers trois applications de navigation. Module PUR, sans import. */

export type DirectionLink = { id: "apple" | "google" | "waze"; label: string; href: string };

export function directionLinks(address: string): DirectionLink[] {
  const q = encodeURIComponent(address.trim());
  return [
    { id: "apple", label: "Plans (Apple)", href: `https://maps.apple.com/?q=${q}` },
    { id: "google", label: "Google Maps", href: `https://www.google.com/maps/search/?api=1&query=${q}` },
    { id: "waze", label: "Waze", href: `https://waze.com/ul?q=${q}&navigate=yes` },
  ];
}
