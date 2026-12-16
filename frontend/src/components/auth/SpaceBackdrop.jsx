import { useMemo } from "preact/hooks";
import clouds from "./planet-clouds.svg";

function starStyle() {
  const size = 1.8 + Math.random() ** 2 * 3.5;
  return {
    left: `${Math.random() * 100}%`,
    top: `${Math.random() * 93}%`,
    width: size,
    height: size,
    "--drift-x": `${Math.random() * 80 - 40}px`,
    "--drift-y": `${Math.random() * 60 - 30}px`,
    animationDuration: `${12 + Math.random() * 20}s`,
    animationDelay: `${-Math.random() * 32}s`,
  };
}

export default function SpaceBackdrop() {
  const stars = useMemo(() => Array.from({ length: 180 }, starStyle), []);

  return (
    <div
      aria-hidden="true"
      className="site-space pointer-events-none fixed -inset-3 overflow-hidden blur-[2px]">
      {stars.map((style, index) => (
        <span key={index} className="site-star absolute rounded-full bg-white" style={style} />
      ))}
      <div className="site-planet">
        <svg viewBox="0 0 640 640" preserveAspectRatio="none" className="size-full">
          <image href={clouds} width="640" height="640" />
        </svg>
      </div>
    </div>
  );
}
