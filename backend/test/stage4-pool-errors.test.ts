import assert from "node:assert/strict";
import { test } from "node:test";
import pg from "pg";
import { createPool } from "../src/infrastructure/postgres/create-pool.js";

// 학습용 DB를 건드리지 않도록 별도 테스트 DB 주소가 있을 때만 실행한다.
const DATABASE_URL = process.env.TEST_DATABASE_URL;

// 풀에 'error' 리스너가 없으면 유휴 연결 오류가 처리되지 않은 이벤트로 올라와 프로세스가 죽는다.
// 이 테스트는 그 상황을 실제로 만든다: 풀이 가진 유휴 연결을 DB 쪽에서 끊는다.
test(
    "유휴 연결이 끊겨도 프로세스는 죽지 않고 오류를 보고하며 풀은 계속 쓸 수 있다",
    { skip: DATABASE_URL ? false : "TEST_DATABASE_URL 없음", timeout: 10_000 },
    async () => {
        const errors: Error[] = [];
        const pool = createPool(DATABASE_URL as string, (error) => {
            errors.push(error);
        });
        const admin = new pg.Client({ connectionString: DATABASE_URL });

        try {
            const client = await pool.connect();
            const { rows } = await client.query("SELECT pg_backend_pid() AS pid");
            client.release(); // 이제 풀 안에서 유휴 상태다.

            await admin.connect();
            await admin.query("SELECT pg_terminate_backend($1)", [rows[0].pid]);

            for (let i = 0; i < 50 && errors.length === 0; i++) {
                await new Promise((resolve) => setTimeout(resolve, 100));
            }

            assert.equal(errors.length, 1); // 오류가 리스너로 전달됐다.
            const alive = await pool.query("SELECT 1 AS ok"); // 죽은 연결은 버려지고 새 연결로 처리한다.
            assert.equal(alive.rows[0].ok, 1);
        } finally {
            await admin.end();
            await pool.end();
        }
    },
);
