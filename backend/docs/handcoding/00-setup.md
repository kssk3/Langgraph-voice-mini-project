# 0단계. 설정 확인

> 완료 기준: 프론트엔드·백엔드 의존성을 워크스페이스에서 확인하고 로컬 DB가 준비됐다.

## 확인하기

프로젝트 루트에서 실행한다.

```bash
node --version
```

```bash
npm ls --workspaces --depth=0
```

```bash
docker compose up -d --wait postgres
```

```bash
docker compose ps
```

`v24.x`, 두 워크스페이스의 패키지 목록, `postgres`의 `healthy` 상태가 보이면 된다.

## 손코딩 전에 바꿀 설정 두 가지

### 1. `backend/package.json`의 `scripts`에 `test` 추가

새 패키지를 설치하지 않는다. Node 24에 내장된 테스트 러너(`node:test`)를 쓰고, `tsx`가 TypeScript를 바로 실행한다.

```json
  "scripts": {
    "dev": "tsx watch --env-file=.env src/main.ts",
    "typecheck": "tsc --noEmit",
    "test": "node --import tsx --test \"test/**/*.test.ts\""
  },
```

### 2. `backend/tsconfig.json`의 `include`에 `test`, `scripts` 추가

테스트와 관찰용 스크립트도 strict 타입검사를 받게 한다.

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "types": ["node"],
    "strict": true,
    "verbatimModuleSyntax": true,
    "skipLibCheck": true,
    "noEmit": true
  },
  "include": ["src/**/*.ts", "test/**/*.ts", "scripts/**/*.ts"]
}
```

## 확인하기

아직 소스가 없으므로 `typecheck`는 "입력 파일 없음" 오류가 정상이다. 1단계의 첫 파일을 쓰면 사라진다.

## 스스로 설명해 보기

- `.env`와 `.env.example`은 각각 무슨 역할이고, 왜 `.env`만 git에서 제외되는가?
- PostgreSQL이 컨테이너 안에서는 `5432`, 밖에서는 `5433`인 이유는?
