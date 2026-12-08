// components/weather/wave-48h/index.js
const perf = require('../../../utils/perf');

Component({
  properties: {
    list: { type: Array, value: [] },
    scale: { type: Number, value: 0.5 },
  },

  data: {
    lowPerf: perf.isLowPerf(),
  },
});
