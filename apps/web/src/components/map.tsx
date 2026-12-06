import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { useEffect } from "react";
import { Circle, MapContainer, Marker, Polygon, Polyline, Popup, TileLayer, useMap, useMapEvents } from "react-leaflet";

export interface Pin { id: string; lat: number; lng: number; color?: string; label?: string; size?: number; popup?: React.ReactNode; onClick?: () => void }
export interface Line { id: string; points: [number, number][]; color?: string; dashed?: boolean; weight?: number }
export interface Zone { id: string; polygon?: [number, number][]; center?: [number, number]; radiusM?: number; color?: string; name?: string }

const icon = (color: string, text = "", size = 22) => L.divIcon({ className: "", html: `<div class="pin" style="width:${size}px;height:${size}px;background:${color}">${text}</div>`, iconSize: [size, size], iconAnchor: [size / 2, size / 2] });

function Fit({ points, padding = 40, once }: { points: [number, number][]; padding?: number; once?: boolean }) {
  const map = useMap();
  const key = once ? points.length > 0 : JSON.stringify(points);
  useEffect(() => {
    if (!points.length) return;
    if (points.length === 1) map.setView(points[0], Math.max(map.getZoom(), 13));
    else map.fitBounds(L.latLngBounds(points), { padding: [padding, padding], maxZoom: 15 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return null;
}

function Clicks({ onClick }: { onClick: (lat: number, lng: number) => void }) {
  useMapEvents({ click: (e) => onClick(e.latlng.lat, e.latlng.lng) });
  return null;
}

/** OpenStreetMap tiles (no key needed). */
export function MapView({ pins = [], lines = [], zones = [], height = 420, center = [52.515, 13.4], zoom = 11, fit = true, fitOnce, onClick }: { pins?: Pin[]; lines?: Line[]; zones?: Zone[]; height?: number | string; center?: [number, number]; zoom?: number; fit?: boolean; fitOnce?: boolean; onClick?: (lat: number, lng: number) => void }) {
  const fitPoints: [number, number][] = [...pins.map((p) => [p.lat, p.lng] as [number, number]), ...lines.flatMap((l) => l.points)];
  return (
    <div style={{ height }} className="overflow-hidden rounded-xl border border-line">
      <MapContainer center={center} zoom={zoom} style={{ height: "100%", width: "100%" }} scrollWheelZoom>
        <TileLayer attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
        {zones.map((z) => z.polygon ? <Polygon key={z.id} positions={z.polygon} pathOptions={{ color: z.color ?? "#6366f1", weight: 1.5, fillOpacity: 0.08 }}>{z.name && <Popup>{z.name}</Popup>}</Polygon>
          : z.center && z.radiusM ? <Circle key={z.id} center={z.center} radius={z.radiusM} pathOptions={{ color: z.color ?? "#6366f1", weight: 1.5, fillOpacity: 0.08 }}>{z.name && <Popup>{z.name}</Popup>}</Circle> : null)}
        {lines.map((l) => <Polyline key={l.id} positions={l.points} pathOptions={{ color: l.color ?? "#0f766e", weight: l.weight ?? 4, opacity: 0.8, dashArray: l.dashed ? "6 8" : undefined }} />)}
        {pins.map((p) => (
          <Marker key={p.id} position={[p.lat, p.lng]} icon={icon(p.color ?? "#0f766e", p.label ?? "", p.size)} eventHandlers={p.onClick ? { click: p.onClick } : undefined}>
            {p.popup && <Popup>{p.popup}</Popup>}
          </Marker>
        ))}
        {fit && <Fit points={fitPoints} once={fitOnce} />}
        {onClick && <Clicks onClick={onClick} />}
      </MapContainer>
    </div>
  );
}

export const COLORS = { vehicle: "#0f766e", pickup: "#1d4ed8", dropoff: "#b45309", delivered: "#15803d", problem: "#b91c1c", depot: "#475569", idle: "#64748b" };
