const runPalette = [
  ["#1D4ED8","#82AAFF"],
  ["#A21CAF","#EE8BF5"],
  ["#08774A","#62DB9F"],
  ["#B44708","#FF9D68"],
  ["#087785","#60D1E2"],
  ["#B92250","#FC8BAB"],
  ["#6741BF","#BBA5FF"],
  ["#677409","#C2D86C"],
  ["#9B5018","#EFB46F"],
  ["#2F63A0","#7FB9F2"],
  ["#8F3470","#F3A4D3"],
  ["#31701B","#9BD982"],
  ["#AA2630","#FF898E"],
  ["#186D6A","#67DBC9"],
  ["#78590C","#F2CD6E"],
  ["#5449A8","#A8A1F5"],
] as const;

function seriesIndex(id: string) {
  let hash = 2166136261;
  for (let index = 0; index < id.length; index++) {
    hash = Math.imul(hash ^ id.charCodeAt(index), 16777619);
  }
  return hash >>> 0;
}

function paletteStroke(index: number) {
  const [light, dark] = runPalette[index % runPalette.length];
  return `light-dark(${light}, ${dark})`;
}

export function runColor(id: string, theme?: "abyssus" | "vallum") {
  const index = seriesIndex(id);
  if (!theme) return paletteStroke(index);
  return runPalette[index % runPalette.length][theme === "abyssus" ? 1 : 0];
}
