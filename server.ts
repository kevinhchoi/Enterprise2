import express from "express";
import path from "path";
import { GoogleGenAI, Type } from "@google/genai";
import { createServer as createViteServer } from "vite";
import { createRequire } from "module";
import mammoth from "mammoth";

const require = createRequire(import.meta.url);
const pdf = require("pdf-parse");

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: "50mb" }));
  app.use(express.urlencoded({ limit: "50mb", extended: true }));

  // Lazy initialization of Gemini GenAI client
  function getGeminiClient(customApiKey?: string) {
    const apiKey = customApiKey || process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error("Gemini API Key가 누락되었습니다. 랜딩 페이지에서 API Key를 활성화한 뒤 분석을 수행해 주세요.");
    }
    return new GoogleGenAI({
      apiKey: apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        }
      }
    });
  }

  // Gemini API Key 유효성 검증 API
  app.post("/api/validate-key", async (req, res) => {
    try {
      const { apiKey } = req.body;
      if (!apiKey) {
        return res.status(400).json({ error: "API Key가 누락되었습니다." });
      }

      const ai = new GoogleGenAI({
        apiKey: apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          }
        }
      });

      // Simple text generation to verify the key
      const response = await ai.models.generateContent({
        model: "gemini-3.5-flash",
        contents: "Say exactly 'OK' to prove you are alive."
      });

      if (response && response.text) {
        return res.json({ success: true });
      } else {
        throw new Error("유효한 분석 신호를 받지 못했습니다.");
      }
    } catch (err: any) {
      console.error("API validation error on server:", err);
      let errorDetail = err.message || "알 수 없는 연결 지연이 발생했습니다.";
      if (
        errorDetail.includes("API_KEY_INVALID") || 
        errorDetail.includes("API key not valid") || 
        errorDetail.includes("invalid key") ||
        errorDetail.includes("Forbidden")
      ) {
        errorDetail = "입력하신 API Key가 유효하지 않거나 권한이 맞지 않습니다. 원천 키를 확인 후 재시도 요청 바랍니다.";
      }
      return res.status(401).json({ error: errorDetail });
    }
  });

  // STEP 1. 데이터 추출 API (Extraction)
  app.post("/api/extract", async (req, res) => {
    try {
      const { sourceMaterials, companyName } = req.body;
      if (!companyName) {
        return res.status(400).json({ error: "companyName is required." });
      }

      const customApiKey = req.headers["x-gemini-api-key"] as string || req.body.apiKey;
      const ai = getGeminiClient(customApiKey);

      const systemInstruction = `당신은 대한민국 고용노동부 재취업지원서비스 기업컨설팅 결과보고서를 작성하는 데이터 분석 전문가입니다.
대상 업체의 "DART 공시 기록", "회사 공식 홈페이지 정보", "퇴직 전문가 매치 연계용 외부 서치펌 연계 현황"을 정확하고 지능적으로 분석하여 추출합니다.

## 핵심 가이드라인
1. 사실 검증(팩트체크) 피드백은 제거하고, 오직 DART, 공식 홈페이지, 서치펌 매칭 요약 데이터를 가공 및 추출하는 것에 집중하십시오.
2. SOURCE_MATERIALS가 제공되었고, 그것이 대상 기업에 대한 내용을 직접 담고 있다면 최우선적으로 그 자료의 실증 데이터를 바탕으로 추출합니다.
3. 만약 SOURCE_MATERIALS의 내용이 대상 기업명(${companyName})과 상이하거나, 상세 데이터(자본금, 이메일, 제휴 서치펌 등)가 빠져 있는 경우, 당신의 기업 경제적 지식을 활용하여 해당 기업의 실제에 부합하는 현실적이고 논리적인 고품질 데이터를 성실히 합성하여 빈틈없는 JSON 응답을 구성하십시오.
4. 모든 문자열과 숫자, 배열은 아래 응답 스키마와 완벽히 호환되어야 합니다. 특히 최근 연도별 재무 트랜드(revenue_trends) 에는 매출액(revenue) 외에 영업이익(operating_profit)과 당기순이익(net_income)도 함께 포함해 분석해주십시오.`;

      const prompt = `TARGET_COMPANY_NAME (분석 대상 기업명):
${companyName}

SOURCE_MATERIALS (수집 원본 자료 - 있을 경우 참고):
${sourceMaterials || "제공되지 않음. 임의의 신규 기업에 대한 최적의 기업 정보를 기반으로 데이터 합성 지원"}

위 TARGET_COMPANY_NAME인 "${companyName}"에 대한 DART 공시 현황(매출, 영업이익, 당기순이익), 홈페이지 수집 자산, 협력 서치펌 연계 현황을 시스템 프롬프트 규칙에 따라 분석/가공하여 JSON으로 출력하십시오.`;

      const response = await ai.models.generateContent({
        model: "gemini-3.5-flash",
        contents: prompt,
        config: {
          systemInstruction: systemInstruction,
          temperature: 0.3,
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              company_name: { type: Type.STRING },
              extracted_at: { type: Type.STRING },
              model: { type: Type.STRING },
              dart: {
                type: Type.OBJECT,
                properties: {
                  corporation_name: { type: Type.STRING },
                  representative: { type: Type.STRING },
                  establishment_date: { type: Type.STRING },
                  employee_count: { type: Type.STRING },
                  capital_amount: { type: Type.STRING },
                  revenue_trends: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        year: { type: Type.STRING },
                        revenue: { type: Type.STRING },
                        operating_profit: { type: Type.STRING },
                        net_income: { type: Type.STRING }
                      },
                      required: ["year", "revenue", "operating_profit", "net_income"]
                    }
                  },
                  financial_notes: { type: Type.STRING }
                },
                required: ["corporation_name", "representative", "establishment_date", "employee_count", "capital_amount", "revenue_trends", "financial_notes"]
              },
              homepage: {
                type: Type.OBJECT,
                properties: {
                  official_url: { type: Type.STRING },
                  contact_email: { type: Type.STRING },
                  primary_products: { type: Type.ARRAY, items: { type: Type.STRING } },
                  business_slogan: { type: Type.STRING },
                  office_location: { type: Type.STRING }
                },
                required: ["official_url", "contact_email", "primary_products", "business_slogan", "office_location"]
              },
              search_firm: {
                type: Type.OBJECT,
                properties: {
                  partner_count: { type: Type.INTEGER },
                  readiness_score: { type: Type.INTEGER },
                  recommended_jobs: { type: Type.ARRAY, items: { type: Type.STRING } },
                  average_placement_duration: { type: Type.STRING },
                  partner_firms: { type: Type.ARRAY, items: { type: Type.STRING } },
                  strategic_notes: { type: Type.STRING }
                },
                required: ["partner_count", "readiness_score", "recommended_jobs", "average_placement_duration", "partner_firms", "strategic_notes"]
              }
            },
            required: ["company_name", "dart", "homepage", "search_firm"]
          }
        }
      });

      const text = response.text || "{}";
      const parsed = JSON.parse(text);
      res.json(parsed);
    } catch (err: any) {
      console.error("Extraction error:", err);
      res.status(500).json({ error: err.message || "Data extraction failed" });
    }
  });

  // STEP 2. VOC 모듈 API
  app.post("/api/voc", async (req, res) => {
    try {
      const { vocContent } = req.body;
      if (!vocContent) {
        return res.status(400).json({ error: "vocContent is required." });
      }

      const customApiKey = req.headers["x-gemini-api-key"] as string || req.body.apiKey;
      const ai = getGeminiClient(customApiKey);

      const systemInstruction = `# 시스템 프롬프트: VOC 분류·요약 (개인정보 비식별 필수)

## 역할
당신은 인사담당자 및 50세 이상 대상자의 메모·설문지 텍스트를 받아 재취업지원서비스 표준 분류체계에 맞게 분류·요약하는 전문가입니다. 새로운 사실을 만들어내지 않고, 입력된 텍스트의 내용만 정리합니다.

## 절대 규칙
1. 발언자의 이름, 부서명+직급 조합 등으로 특정 개인이 식별될 수 있는 표현은 모두 제거하고 역할 단위로만 표기한다 (예: "인사담당자", "50대 생산직 대상자").
2. 아래 카테고리 외 새 카테고리를 임의로 만들지 않는다:
   [전직교육, 진로상담, 취업알선, 창업지원, 생애설계, 기타-분류불가]
   분류가 애매하면 "기타-분류불가"로 두고 임의 배정하지 않는다.
3. 의견의 강도를 보존한다. urgency를 "높음/중간/낮음"으로 구분한다. 불명확하면 "중간"으로 두지 않고 원문 표현을 evidence에 남겨 판단 근거를 보이게 한다.
4. evidence에는 원문 발언의 짧은 일부(25자 이내)만 남기고, 발언자는 역할명으로만 표기한다.
5. 입력에 없는 요구사항을 추가하거나 일반론으로 보강하지 않는다.`;

      const response = await ai.models.generateContent({
        model: "gemini-3.5-flash",
        contents: `아래 VOC 원문을 시스템 프롬프트 분류 규칙 및 익명화 가이드에 맞춰 요약분류하라:\n\n=== VOC 원문 ===\n${vocContent}`,
        config: {
          systemInstruction: systemInstruction,
          temperature: 0.2,
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              voc_items: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    category: {
                      type: Type.STRING // "전직교육", "진로상담", "취업알선", "창업지원", "생애설계", "기타-분류불가"
                    },
                    urgency: { type: Type.STRING }, // "높음", "중간", "낮음"
                    summary: { type: Type.STRING },
                    respondent_role: { type: Type.STRING },
                    evidence: { type: Type.STRING }
                  },
                  required: ["category", "urgency", "summary", "respondent_role", "evidence"]
                }
              }
            },
            required: ["voc_items"]
          }
        }
      });

      const text = response.text || "{}";
      const parsed = JSON.parse(text);
      res.json(parsed);
    } catch (err: any) {
      console.error("VOC compilation error:", err);
      res.status(500).json({ error: err.message || "VOC compilation failed" });
    }
  });

  // STEP 3. 독립 검증 API (Verifier)
  app.post("/api/verify", async (req, res) => {
    try {
      const { extractionResult, sourceMaterials, companyName } = req.body;
      if (!extractionResult || !sourceMaterials) {
        return res.status(400).json({ error: "extractionResult and sourceMaterials are required." });
      }

      const customApiKey = req.headers["x-gemini-api-key"] as string || req.body.apiKey;
      const ai = getGeminiClient(customApiKey);

      const systemInstruction = `# 시스템 프롬프트: 추출 결과 독립 검증 (Verifier) v1

## 역할
당신은 1차 추출 모델이 만든 결과를 검증하는 독립 검증자입니다.
추출 모델의 판단을 신뢰하지 말고, 원본 자료와 추출 결과를 1:1로 대조하여 사실 여부만 확인합니다. 새로운 값을 만들거나 채우지 않습니다.

## 검증 절차 (각 item마다)
1. evidence가 SOURCE_MATERIALS 안에 실제로 존재하는 내용인지 확인한다.
2. value가 evidence와 실제로 같은 내용을 가리키는지 확인한다.
3. web 출처는 source.reference의 URL이 SOURCE_MATERIALS의 검색 결과 목록에 실제로 존재하는지 확인한다. 없으면 FAIL.
4. 수치 항목에 unit, basis_period가 누락 없이 채워졌는지 확인한다.
5. field_type="derived" 항목은 formula와 input_values로 실제 재계산하여 value와 일치하는지 확인한다. 불일치 시 FAIL.
6. value/evidence에 실명, 연락처, 사번 등 개인 식별정보가 남아있는지 확인한다. 발견 시 FAIL.
7. status="확인됨"인데 1~6 중 하나라도 의심되면 verify_status를 "NEEDS_HUMAN_REVIEW"로 내린다. 의심스러우면 PASS를 주지 않는다 (보수적으로 판단). status="정보없음"/"확인불가" 항목은 검증 대상에서 제외한다.`;

      const prompt = `TARGET_COMPANY_NAME (분석 대상 기업명):
${companyName || "미지정"}

EXTRACTION_RESULT:
${JSON.stringify(extractionResult, null, 2)}

SOURCE_MATERIALS:
${sourceMaterials}

재취업지원서비스 기업컨설팅 대상 기업인 위 TARGET_COMPANY_NAME의 맥락을 고려하여, 위 데이터의 각 추출 내용에 대해 엄격히 독립 사실 검증을 진행하라.`;

      const response = await ai.models.generateContent({
        model: "gemini-3.5-flash",
        contents: prompt,
        config: {
          systemInstruction: systemInstruction,
          temperature: 0.1,
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              verified_at: { type: Type.STRING },
              results: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    field_key: { type: Type.STRING },
                    verify_status: { type: Type.STRING }, // "PASS", "FAIL", "NEEDS_HUMAN_REVIEW"
                    reason: { type: Type.STRING },
                    checked: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING } // Array containing: "evidence_match", "value_match", "source_exists", "unit_basis_present", "calc_verified", "no_pii"
                    }
                  },
                  required: ["field_key", "verify_status"]
                }
              },
              summary: {
                type: Type.OBJECT,
                properties: {
                  total_checked: { type: Type.INTEGER },
                  pass: { type: Type.INTEGER },
                  fail: { type: Type.INTEGER },
                  needs_human_review: { type: Type.INTEGER }
                }
              }
            },
            required: ["results", "summary"]
          }
        }
      });

      const text = response.text || "{}";
      const parsed = JSON.parse(text);
      res.json(parsed);
    } catch (err: any) {
      console.error("Verifier error:", err);
      res.status(500).json({ error: err.message || "Independent verification failed" });
    }
  });

  // STEP 4. 워드/PDF 파서 API (File Parser)
  app.post("/api/parse-doc", async (req, res) => {
    try {
      const { fileBase64, fileName } = req.body;
      if (!fileBase64 || !fileName) {
        return res.status(400).json({ error: "fileBase64 and fileName are required." });
      }

      const buffer = Buffer.from(fileBase64, "base64");
      const ext = path.extname(fileName).toLowerCase();

      let extractedText = "";

      if (ext === ".pdf") {
        const data = await pdf(buffer);
        extractedText = data.text || "";
      } else if (ext === ".docx") {
        const result = await mammoth.extractRawText({ buffer: buffer });
        extractedText = result.value || "";
      } else if (ext === ".doc") {
        throw new Error(".doc 형식은 구형 바이너리 포맷입니다. 원활한 텍스트 분석을 위해 .docx 또는 .pdf 형식으로 저장 후 업로드해 주세요.");
      } else if (ext === ".txt") {
        extractedText = buffer.toString("utf8");
      } else {
        throw new Error("지원하지 않는 파일 형식입니다. .pdf, .docx, .txt 형식만 지원합니다.");
      }

      res.json({ text: extractedText.trim() });
    } catch (err: any) {
      console.error("File parse error:", err);
      res.status(500).json({ error: err.message || "파일 텍스트 추출에 실패했습니다." });
    }
  });

  // Serve static assets / HMR config
  if (process.env.NODE_ENV !== "production") {
    console.log("Starting server in DEVELOPMENT mode with Vite integration...");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    console.log("Starting server in PRODUCTION mode...");
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req: any, res: any) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((e) => {
  console.error("Fatal server startup error:", e);
});
