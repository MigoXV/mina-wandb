declare module "plotly.js-dist-min" {
  const Plotly: {
    newPlot(element: HTMLElement, data: object[], layout: object, options: object): Promise<unknown>;
    purge(element: HTMLElement): void;
  };
  export default Plotly;
}
