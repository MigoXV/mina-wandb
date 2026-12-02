declare module "plotly.js-dist-min" {
  const Plotly: {
    newPlot(element: HTMLElement, data: object[], layout: object, options: object): Promise<unknown>;
    relayout(element: HTMLElement, layout: object): Promise<unknown>;
    purge(element: HTMLElement): void;
    Plots: { resize(element: HTMLElement): Promise<unknown> };
  };
  export default Plotly;
}
