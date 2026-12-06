import { useEffect, useRef, useState } from "react";

export type FeedStatus = "connecting" | "live" | "offline";
export interface Tick { price: number; time: string }

const WS_URL = "wss://ws-feed.exchange.coinbase.com";
const FLUSH_MS = 1000; // USDT can tick many times a second: batch updates into one render per second

/**
 * Live prices from Coinbase's public WebSocket (no key, straight from the browser).
 * One subscribe message per product, so a delisted product only fails on its own.
 * Reconnects every 5 s if the connection drops.
 */
export function useCoinbaseTicker(products: string[]) {
  const [ticks, setTicks] = useState<Record<string, Tick>>({});
  const [status, setStatus] = useState<FeedStatus>("connecting");
  const buffer = useRef<Record<string, Tick>>({});
  const key = products.join(",");

  useEffect(() => {
    let ws: WebSocket | null = null;
    let retry: number | undefined;
    let closed = false;

    const connect = () => {
      setStatus("connecting");
      ws = new WebSocket(WS_URL);
      ws.onopen = () => {
        for (const p of key.split(",").filter(Boolean)) {
          ws?.send(JSON.stringify({ type: "subscribe", product_ids: [p], channels: ["ticker"] }));
        }
      };
      ws.onmessage = (ev) => {
        const m = JSON.parse(ev.data as string);
        if (m.type === "ticker" && m.price) buffer.current[m.product_id] = { price: Number(m.price), time: m.time };
      };
      ws.onclose = () => {
        if (closed) return;
        setStatus("offline");
        retry = window.setTimeout(connect, 5000);
      };
      ws.onerror = () => ws?.close();
    };

    const flush = window.setInterval(() => {
      if (Object.keys(buffer.current).length === 0) return;
      const batch = buffer.current;
      buffer.current = {};
      setTicks((t) => ({ ...t, ...batch }));
      setStatus("live");
    }, FLUSH_MS);

    connect();
    return () => {
      closed = true;
      window.clearTimeout(retry);
      window.clearInterval(flush);
      ws?.close();
    };
  }, [key]);

  return { ticks, status };
}
