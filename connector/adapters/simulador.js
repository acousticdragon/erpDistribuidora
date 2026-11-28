/** Simulador: alterna reposo, peso inestable y peso estable para probar todo el circuito sin balanza física. */
module.exports = (opts) => {
  let t = 0; const base = opts.weightKg ?? 1.25;
  return {
    async read() {
      t++; const phase = t % 20;
      if (opts.disconnected) return { status: 'DESCONECTADA' };
      if (phase < 5) return { status: 'OK', weight: '0.000', tare: '0.000', unit: 'kg', stable: true };
      if (phase < 9) return { status: 'OK', weight: (base * (0.5 + Math.random())).toFixed(3), tare: '0.000', unit: 'kg', stable: false };
      return { status: 'OK', weight: base.toFixed(3), tare: '0.000', unit: 'kg', stable: true };
    },
    async sendPlu(items) { console.log('[simulador] recibiría', items.length, 'productos'); },
  };
};
