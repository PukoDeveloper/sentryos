OS.console.writeLine('=== QuickJS Math Benchmark ===');

const start = OS.system.getHighResolutionTime();
let total = 0;

for (let i = 1; i <= 25000; i += 1) {
    total += Math.sqrt(i) * Math.sin(i) * Math.cos(i) + Math.log(i + 1);
}

const finish = OS.system.getHighResolutionTime();
OS.console.writeLine('Result: ' + total);
OS.console.writeLine('Duration: ' + (finish - start).toFixed(3) + ' ms');
