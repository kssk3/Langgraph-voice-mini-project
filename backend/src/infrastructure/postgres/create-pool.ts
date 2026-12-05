import pg from "pg";

// 체크포인터와 주소록이 함께 쓰는 연결 풀을 만든다.
// 풀 안에서 놀고 있는 연결이 DB 재시작이나 네트워크 문제로 끊기면 pg-pool이 'error' 이벤트를 내보낸다.
// 리스너가 없으면 처리되지 않은 이벤트로 프로세스가 죽는다. 진행 중인 쿼리의 실패는 이 경로가 아니라
// 쿼리의 rejection으로 오고, 그쪽은 HTTP 오류 처리기가 500으로 바꾼다.
export function createPool(
    connectionString: string,
    onError: (error: Error) => void,
): pg.Pool {
    const pool = new pg.Pool({ connectionString });
    pool.on("error", onError);
    return pool;
}
