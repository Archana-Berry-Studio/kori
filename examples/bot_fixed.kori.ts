"use kori:frozen";
type Session = { id: i32; active: bool; score: f64 };

const pool = new FixedArray<Session, 500_000>();
for (let i = 0; i < pool.length; i++) {
  pool[i] = { id: i, active: i % 2 === 0, score: i * 0.25 };
}
console.log("fixed", pool.length, pool.id[123], pool[123].id, pool[123].active, pool[123].score);
