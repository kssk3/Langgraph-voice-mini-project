import { VoiceMailApp } from "@/components/voice-mail-app";

// 페이지는 서버 컴포넌트로 두고, 상호작용이 필요한 부분만 클라이언트 컴포넌트로 내린다.
export default function Home() {
  return <VoiceMailApp />;
}
