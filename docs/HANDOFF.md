# 인수인계 문서 — AI Video Studio

다른 Claude 계정(또는 새 대화)에서 이 프로젝트를 이어서 작업하기 위한 요약입니다.
전체 대화 원문은 [`conversation-history.md`](./conversation-history.md)에 있습니다.

## 새 계정에서 이어가는 방법

1. 새 Claude 계정에서 GitHub을 연결합니다 (claude.ai → 설정 → 커넥터, 또는 https://claude.ai/connect-github).
   이 저장소 `Yuna123-tech/video`에 Claude GitHub 앱 접근 권한이 있어야 합니다.
2. Claude Code(웹 claude.ai/code 또는 데스크톱 앱 코드 탭)에서 이 저장소를 선택해 새 세션을 엽니다.
3. 첫 메시지로 아래를 붙여 넣습니다.

```
docs/HANDOFF.md와 docs/conversation-history.md를 먼저 읽고 이 프로젝트의 지금 상태를 파악해 줘.
그다음 내가 이어서 요청하는 작업을 해 줘. 원칙: 돈이 최대한 안 드는 방향, 설명은 한국어로 쉽게.
```

## 프로젝트 한눈에 보기

- **무엇**: 대본이나 내 사진을 넣으면, 내 캐릭터가 설명하는 유튜브 영상(자연스러운 TTS, 한/영 자막, 썸네일, SRT, 챕터)을 자동으로 만드는 웹 앱
- **사이트**: https://yuna123-tech.github.io/video/ (GitHub Pages, `main`에 push하면 자동 배포)
- **저장소**: https://github.com/Yuna123-tech/video (공개)
- **기술**: React 19 + Vite + TypeScript, Google Gemini API(`@google/genai` 3.3.0), 브라우저 캔버스로 영상 렌더링(MediaRecorder)
- **출발점**: Google AI Studio에서 만든 "AI Video Creator Studio"를 가져와 크게 확장

## 사용자의 원칙·선호 (꼭 지킬 것)

- **돈을 최대한 안 쓰는 방향.** Google 무료 등급 키 기준으로 동작해야 함. 유료 서비스는 사용자가 원할 때만.
- 사용자는 개발자가 아님 → 설명은 **한국어로, 쉬운 말로**.
- 공개 사이트/저장소에 **API 키를 절대 넣지 않음** (배포 빌드는 키를 비우고, 사용자가 앱 안에서 키를 입력해 브라우저에만 저장).
- 레퍼런스 영상(유튜브·인스타)은 이 작업 환경에서 직접 볼 수 없었음 → 캡처나 영상 파일로 받아서 반영.

## 지금까지 만든 기능 (버전별 상세는 README.md)

| 영역 | 내용 |
|---|---|
| TTS | 말투·속도 연출 지시, 읽기용 텍스트(숫자·영어 발음형), 발음 사전, 무음 제거·음량 평준화, 16개 목소리 |
| 내 목소리 | 샘플(10~30초) + 공식 영어 동의 문장 녹음 → Gemini 음성 복제(`ai.voices.create`, `store:false`), 키는 브라우저에만 저장, Gemini 3.8 Flash TTS로 합성 |
| 영상 스타일 | **설명 카드형**(기본: 배경 + 진행자 캐릭터 + 움직이는 카드 6종) / 이미지 풀화면형 |
| 카드 테마 | 깔끔한 화이트·다크 테크·칠판·공책·신문·네온·파스텔 (코드로 그림, 추가 비용 0) |
| 캐릭터 | AI로 한 번 그려 저장(초록 배경 → 자동 누끼), 포즈 6종, 숨쉬기·말할 때 들썩임·포즈 전환 연출, 머리 위 이모트 |
| 사진 | 대본 + 내 사진 자동 배치, 사진만으로 편집, 장면별 사진 교체, 흐린 배경 레터박스 |
| 썸네일 | 후킹 문구 자동 생성, 레이아웃 4종(한 단어 노란 박스 강조 포함), 내 사진 AI 보정 |
| 레퍼런스 | 영상 파일 → 컷 수·프레임·소리 분석 → 스타일/테마/말투/비율 자동 설정 + 대본 연출 메모 |
| 내보내기 | 영상(MP4/WebM), SRT 3종, 유튜브 챕터, **Claude Code용 프로젝트 zip**(HyperFrames/Remotion/lemo-opuscar용) |
| 요금 방지 | 하루 호출 한도, Google 한도 소진 시 즉시 중단, 생성 전 확인, "빈 장면 채우기", 절약 모드, 음성·분석 캐시 |
| 배포 | GitHub Actions → GitHub Pages (`.github/workflows/deploy.yml`) |

## 코드 구조

```
App.tsx                       화면 전체와 생성 흐름(분석 → 그림/음성 병렬 → 미리보기)
components/
  VideoPlayer.tsx             캔버스 미리보기(저장 영상과 같은 엔진)
  PresenterPanel.tsx          진행자 캐릭터 만들기/올리기/포즈
  VoiceClonePanel.tsx         내 목소리 녹음·생성
  ReferencePanel.tsx          레퍼런스 영상 분석
  ThumbnailStudio.tsx         썸네일 제작
  SceneCardEditor.tsx         장면 카드 편집
  PhotoManager.tsx            사진 업로드·순서
  ApiUsagePanel.tsx           API 키·사용량·하루 한도·절약 모드
services/
  geminiService.ts            모든 Gemini 호출(분석, 이미지, TTS, 음성 복제, 레퍼런스), 예산 가드·캐시
  frameRenderer.ts            영상 한 프레임 그리기(테마, 카드, 캐릭터, 자막, 효과) — 미리보기·저장 공용
  recorderService.ts          영상 녹화·다운로드, SRT, 챕터 시간표
  budgetService.ts            하루 한도·한도 소진 판정
  presenterService.ts         캐릭터 누끼·배치·저장
  audioUtils.ts / subtitleUtils.ts / thumbnailService.ts / imageUtils.ts
  recordingUtils.ts           마이크 녹음 → 24kHz WAV
  referenceService.ts         레퍼런스 영상 프레임·컷·소리 추출
  exportService.ts            Claude Code용 zip 만들기
```

## 확인되지 않은 것 (실제 키로 테스트 필요)

모든 기능은 **가짜 API 응답으로만** 끝까지 테스트했습니다. 실제 Gemini로는 아직 확인 못 한 항목:

- 모델 이름: `gemini-3.8-flash`(분석), `gemini-3.1-flash-image`/`gemini-2.5-flash-image`(그림), `gemini-2.5-flash-preview-tts`·`gemini-2.5-pro-preview-tts`(TTS), `gemini-3.8-flash-tts`(내 목소리)
- 음성 복제의 한국어 품질, 무료 등급 사용 가능 여부, 동의 녹음 통과 여부
- AI가 카드 종류·포즈·챕터를 얼마나 잘 고르는지, 레퍼런스 분석 정확도
- 캐릭터 초록 배경 누끼 품질

## 계정을 옮겨도 그대로인 것 / 아닌 것

- **그대로**: 코드, 사이트, 저장소 (GitHub 계정 기준)
- **브라우저에 남는 것**: 앱 안에 입력한 API 키, 만든 캐릭터, 내 목소리 키, 하루 한도 설정 — Claude 계정과 무관하게 **그 브라우저**에 저장됩니다. 다른 기기·브라우저에서는 다시 설정해야 합니다.
- **옮겨지지 않는 것**: 이 Claude 대화 자체 (그래서 이 문서와 대화 기록을 저장해 둠)

## 다음에 해볼 만한 것 (사용자와 논의된 아이디어)

- 인스타그램 레퍼런스 영상 느낌 반영 (캡처 또는 영상 파일 필요 — 아직 못 받음)
- 실제 Gemini 키로 전체 흐름 점검 후 모델 이름·프롬프트 다듬기
- 코난쌤 실습 2~4단계 내용 반영 (1단계만 받음)
