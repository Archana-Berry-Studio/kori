interface Session {
  id: number;
  active: boolean;
  score: number;
}

const pool: Session[] = [];
for (let i = 0; i < 500_000; i++) {
  pool.push({ id: i, active: i % 2 === 0, score: i * 0.25 });
}
const one: Session = { id: 7, active: true, score: 1.5 };
console.log("pool", pool.length, one.id, pool[123].id, pool[123].active, pool[123].score);
