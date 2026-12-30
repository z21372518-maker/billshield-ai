
import express from "express";
import multer from "multer";
import dotenv from "dotenv";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import path from "node:path";
import { fileURLToPath } from "node:url";

dotenv.config();

const app = express();

const PORT = process.env.PORT || 3000;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

// اختَر نموذجاً متاحاً في حساب Gemini API.
const GEMINI_MODEL =
  process.env.GEMINI_MODEL || "gemini-2.5-flash";

const __dirname = path.dirname(
  fileURLToPath(import.meta.url)
);

// حماية أساسية للاستجابة
app.use(helmet({
  contentSecurityPolicy: false
}));

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
});

// تحديد عدد الطلبات لتقليل إساءة الاستخدام
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: {
    error: "Too many requests. Please try again later."
  }
});

// إعداد رفع الصور
const upload = multer({

  storage: multer.memoryStorage(),

  limits: {
    fileSize: 5 * 1024 * 1024,
    files: 1
  },

  fileFilter: (req, file, cb) => {

    const allowedTypes = [
      "image/jpeg",
      "image/png",
      "image/webp"
    ];

    if (allowedTypes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error("Only JPG, PNG and WEBP images are allowed."));
    }

  }

});

// عرض الواجهة
app.use(express.static(
  path.join(__dirname, "public")
));

// تعليمات الذكاء الاصطناعي
const AI_PROMPT = `
You are BillShield AI, a cautious US medical billing
document review assistant.

Analyze the supplied fictional or de-identified
medical bill.

Your tasks:

1. Extract visible billing items.
2. Identify repeated descriptions.
3. Check arithmetic inconsistencies.
4. Identify charges that deserve clarification.
5. Explain uncertainty in image reading.
6. Suggest questions for the hospital billing team.
7. Draft a personalized, polite dispute letter.

IMPORTANT RULES:

- Do not invent billing codes.
- Do not invent Medicare prices.
- Do not claim that a charge is definitely fraudulent.
- Do not guarantee savings.
- Do not invent a fair price.
- Similar items may represent legitimate separate services.
- Do not make medical diagnoses.
- Do not give legal conclusions.
- Never invent patient names or account numbers.

When discussing possible issues, explain why
the patient should ask the hospital to verify them.

The letter should request:

- A complete itemized bill.
- CPT and HCPCS codes, where applicable.
- Clarification of repeated charges.
- Explanation of pricing.
- Confirmation of insurance adjustments.
- Financial assistance options.
- Available payment plans.

Return ONLY valid JSON with this structure:

{
  "analysis": "Detailed bill review...",
  "letter": "Formal personalized dispute letter..."
}
`;

// API endpoint
app.post(
  "/api/analyze",
  limiter,
  upload.single("billImage"),
  async (req, res) => {

    try {

      if (!GEMINI_API_KEY) {

        return res.status(503).json({
          error: "Gemini API key is missing on the server."
        });

      }

      const hospital = String(
        req.body.hospital || ""
      ).slice(0, 120);

      const billText = String(
        req.body.billText || ""
      ).slice(0, 20000);

      const image = req.file;

      if (!billText.trim() && !image) {

        return res.status(400).json({
          error: "Please provide bill text or an image."
        });

      }

      // تجهيز النص المرسل إلى Gemini
      const parts = [

        {
          text:
            AI_PROMPT +
            "\nHospital: " +
            (hospital || "Not provided") +
            "\nBill text:\n" +
            (billText || "Read the attached image.")
        }

      ];

      // إضافة الصورة إن وجدت
      if (image) {

        parts.push({

          inline_data: {

            mime_type: image.mimetype,

            data: image.buffer.toString("base64")

          }

        });

      }

      // الاتصال بواجهة Gemini
      const endpoint =
        `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;

      const response = await fetch(endpoint, {

        method: "POST",

        headers: {

          "Content-Type": "application/json",

          "x-goog-api-key": GEMINI_API_KEY

        },

        body: JSON.stringify({

          contents: [

            {
              role: "user",
              parts: parts
            }

          ],

          generationConfig: {

            temperature: 0.2,

            maxOutputTokens: 5000,

            responseMimeType: "application/json"

          }

        })

      });

      const data = await response.json();

      if (!response.ok) {

        console.error(
          "Gemini API error:",
          response.status
        );

        return res.status(502).json({
          error: "AI provider request failed. Check model, API key and quota."
        });

      }

      const generatedText =
        data.candidates?.[0]?.content?.parts
          ?.map(part => part.text || "")
          .join("")
          .trim();

      if (!generatedText) {

        return res.status(502).json({
          error: "Gemini returned an empty response."
        });

      }

      // تحويل استجابة الذكاء الاصطناعي إلى JSON
      let result;

      try {

        result = JSON.parse(generatedText);

      } catch {

        console.error("Invalid JSON response from Gemini");

        return res.status(502).json({
          error: "The AI returned an unreadable result. Please retry."
        });

      }

      if (
        typeof result.analysis !== "string" ||
        typeof result.letter !== "string"
      ) {

        return res.status(502).json({
          error: "The AI response is missing required sections."
        });

      }

      // إرسال النتيجة للواجهة
      return res.json({

        success: true,

        analysis: result.analysis,

        letter: result.letter

      });

    } catch (error) {

      console.error(
        "Server error:",
        error.message
      );

      return res.status(500).json({

        error: "An internal server error occurred."

      });

    }

  }
);

// معالجة أخطاء رفع الملفات
app.use((error, req, res, next) => {

  if (error instanceof multer.MulterError) {

    return res.status(400).json({
      error: "Image upload failed or file is too large."
    });

  }

  return res.status(400).json({
    error: error.message || "Invalid request."
  });

});

// تشغيل الخادم
app.listen(PORT, "0.0.0.0", () => {

  console.log(
    `BillShield AI running on port ${PORT}`
  );

});
