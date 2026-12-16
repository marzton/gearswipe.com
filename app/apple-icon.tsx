import { ImageResponse } from "next/og";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#111111",
        }}
      >
        <svg width="110" height="110" viewBox="0 0 20 20" fill="none">
          <path d="M3 4 L11 10 L3 16" stroke="#F2F0EA" strokeWidth="2.4" strokeLinecap="square" />
          <path d="M9 4 L17 10 L9 16" stroke="#FF5A1F" strokeWidth="2.4" strokeLinecap="square" />
        </svg>
      </div>
    ),
    size,
  );
}
