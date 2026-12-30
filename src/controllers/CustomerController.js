import 'dotenv/config';
import axios from 'axios';
import pdfmake from 'pdfmake';
import path from 'path';
import sharp from 'sharp';
import { fileURLToPath } from 'url';
import { createClient } from '@supabase/supabase-js';
import { cvDefinition } from '../templates/pdfs/CvPdfTemplate.js';
import OpenAIService from '../services/openai.service.js';
import StorageService from '../services/storage.service.js';

const projectId = process.env.SUPABASE_ID;
const serviceRole = process.env.SUPABASE_ROLE_KEY;
const supabase = createClient(
    `https://${projectId}.supabase.co`,
    serviceRole
);
const currentDirectory = path.dirname(fileURLToPath(import.meta.url));
const regularFontPath = path.resolve(
    currentDirectory,
    '../assets/fonts/roboto/Roboto-VariableFont_wdth,wght.ttf'
);
const italicFontPath = path.resolve(
    currentDirectory,
    '../assets/fonts/roboto/Roboto-Italic-VariableFont_wdth,wght.ttf'
);

pdfmake.setFonts({
    Roboto: {
        normal: regularFontPath,
        bold: regularFontPath,
        italics: italicFontPath,
        bolditalics: italicFontPath
    }
});
pdfmake.setUrlAccessPolicy(() => false);
pdfmake.setLocalAccessPolicy((filePath) => (
    filePath === regularFontPath || filePath === italicFontPath
));

/**
 * Devuelve el primer valor no vacío de una lista.
 * @param {...unknown} values Valores candidatos.
 * @returns {unknown} Primer valor disponible.
 */
function getFirstValue(...values) {
    return values.find((value) => value !== null && value !== undefined && value !== '') ?? '';
}

/**
 * Formatea la tarifa del candidato para mostrarla en el CV.
 * @param {unknown} rate Tarifa almacenada en Supabase.
 * @returns {string} Tarifa lista para mostrar.
 */
function formatHourlyRate(rate) {
    if (rate === null || rate === undefined || rate === '') {
        return 'Rate to be defined';
    }

    if (typeof rate === 'number') {
        return `$${rate} USD / hr`;
    }

    return String(rate);
}

/**
 * Traduce los niveles de inglés más comunes almacenados en español.
 * @param {unknown} level Nivel de inglés almacenado.
 * @returns {string} Nivel normalizado en inglés.
 */
function formatEnglishLevel(level) {
    const normalizedLevel = String(level ?? '').trim();
    const levelTranslations = {
        básico: 'Basic',
        basico: 'Basic',
        principiante: 'Beginner',
        intermedio: 'Intermediate',
        avanzado: 'Advanced',
        bilingüe: 'Bilingual',
        bilingue: 'Bilingual',
        nativo: 'Native'
    };

    return levelTranslations[normalizedLevel.toLowerCase()] ?? normalizedLevel;
}

/**
 * Recorta texto largo sin cortar palabras cuando es posible.
 * @param {unknown} value Texto original.
 * @param {number} maxLength Longitud máxima permitida.
 * @returns {string} Texto ajustado para la plantilla.
 */
function truncateText(value, maxLength) {
    const text = String(value ?? '').trim();

    if (text.length <= maxLength) {
        return text;
    }

    const shortenedText = text.slice(0, maxLength);
    const lastSpace = shortenedText.lastIndexOf(' ');

    return `${shortenedText.slice(0, lastSpace > 0 ? lastSpace : maxLength).trim()}...`;
}

/**
 * Obtiene el bucket y la ruta de un archivo desde una URL de Supabase Storage.
 * @param {string} fileUrl URL pública o firmada del archivo.
 * @returns {{bucket: string, filePath: string}} Ubicación del archivo en Storage.
 */
function parseSupabaseStorageUrl(fileUrl) {
    const url = new URL(fileUrl);
    const storageMarker = '/storage/v1/object/';
    const markerIndex = url.pathname.indexOf(storageMarker);

    if (markerIndex === -1) {
        throw new Error('La URL del CV no pertenece a Supabase Storage.');
    }

    const storagePath = url.pathname.slice(markerIndex + storageMarker.length);
    const pathParts = storagePath.split('/').filter(Boolean);

    if (['public', 'sign', 'authenticated'].includes(pathParts[0])) {
        pathParts.shift();
    }

    const bucket = decodeURIComponent(pathParts.shift() ?? '');
    const filePath = pathParts.map((part) => decodeURIComponent(part)).join('/');

    if (!bucket || !filePath) {
        throw new Error('No fue posible identificar la ubicación del CV original.');
    }

    return { bucket, filePath };
}

/**
 * Construye la ruta del CV TalentQuote junto al archivo original.
 * @param {string} originalPath Ruta del CV original.
 * @returns {string} Ruta destinada al nuevo PDF.
 */
function buildTalentQuoteCvPath(originalPath) {
    const pathParts = originalPath.split('/');
    const originalFileName = pathParts.pop() ?? 'candidate-cv.pdf';
    const fileNameWithoutExtension = originalFileName.replace(/\.[^.]+$/, '');
    const newFileName = `${fileNameWithoutExtension}-tq.pdf`;

    return [...pathParts, newFileName].join('/');
}

/**
 * Descarga una imagen y la convierte a un data URI compatible con pdfmake.
 * @param {string} imageUrl URL de la imagen.
 * @returns {Promise<string>} Imagen codificada o cadena vacía si no está disponible.
 */
async function getImageDataUri(imageUrl) {
    if (!imageUrl) {
        return '';
    }

    try {
        const response = await axios.get(imageUrl, {
            responseType: 'arraybuffer',
            timeout: 15000
        });
        const photoBuffer = await sharp(Buffer.from(response.data))
            .resize(500, 500, { fit: 'cover' })
            .jpeg({ quality: 85 })
            .toBuffer();
        const imageBase64 = photoBuffer.toString('base64');

        return `data:image/jpeg;base64,${imageBase64}`;
    } catch (error) {
        console.error('Error downloading candidate photo:', error.message);
        return '';
    }
}

/**
 * Combina los datos del ingeniero con la información extraída del PDF.
 * @param {object} engineer Registro obtenido desde Supabase.
 * @param {object} extractedCv Datos estructurados extraídos del CV.
 * @returns {object} Datos compatibles con CvPdfTemplate.
 */
function mapCandidateCv(engineer, extractedCv) {
    const languages = [...(extractedCv.languages ?? [])];

    if (engineer.english_level) {
        const englishLevel = `English - ${formatEnglishLevel(engineer.english_level)}`;
        const hasEnglish = languages.some((language) => /ingl[eé]s|english/i.test(language));

        if (!hasEnglish) {
            languages.push(englishLevel);
        }
    }

    return {
        name: getFirstValue(engineer.name, 'Candidate'),
        role: getFirstValue(extractedCv.role, engineer.position, engineer.seniority, 'Software Engineer'),
        location: getFirstValue(engineer.location, engineer.address, 'Remote'),
        hourlyRate: formatHourlyRate(getFirstValue(engineer.hourly_rate, engineer.expected_rate)),
        photo: getFirstValue(engineer.photo, engineer.original_photo),
        about: truncateText(extractedCv.about, 500),
        techStack: (extractedCv.techStack ?? []).slice(0, 12),
        languages: languages.slice(0, 4),
        experience: (extractedCv.experience ?? []).slice(0, 3).map((item) => ({
            ...item,
            responsibilities: (item.responsibilities ?? []).slice(0, 4)
        })),
        education: (extractedCv.education ?? []).slice(0, 3)
    };
}

/**
 * Limita texto profesional para mantener controlado el contexto enviado al modelo.
 * @param {unknown} value Valor almacenado en Supabase.
 * @param {number} maxLength Longitud maxima permitida.
 * @returns {string} Texto normalizado y limitado.
 */
function normalizeSearchText(value, maxLength = 1200) {
    return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

/**
 * Construye un perfil profesional sin datos personales sensibles.
 * @param {object} engineer Registro de la tabla Engineers.
 * @returns {object} Perfil seguro para evaluar con IA.
 */
function mapEngineerForSearch(engineer) {
    return {
        candidateId: engineer.id,
        position: normalizeSearchText(engineer.position, 200),
        seniority: normalizeSearchText(engineer.seniority, 100),
        location: normalizeSearchText(engineer.location, 200),
        englishLevel: normalizeSearchText(engineer.english_level, 100),
        availability: normalizeSearchText(engineer.availability, 200),
        experience: normalizeSearchText(engineer.experience),
        jobExperience: normalizeSearchText(engineer.job_experience, 2500),
        professionalSummary: normalizeSearchText(engineer.presentation_text, 1000),
        hourlyRate: engineer.hourly_rate ?? engineer.expected_rate ?? null,
        status: normalizeSearchText(engineer.status, 100)
    };
}

/**
 * Indica si un registro tiene informacion suficiente y sigue disponible para busqueda.
 * @param {object} engineer Registro de la tabla Engineers.
 * @returns {boolean} Verdadero cuando el candidato puede incluirse en el ranking.
 */
function isSearchableEngineer(engineer) {
    const isHired = String(engineer.status ?? '').trim().toLowerCase() === 'hired';
    const hasProfessionalData = [
        engineer.position,
        engineer.experience,
        engineer.job_experience,
        engineer.presentation_text
    ].some((value) => normalizeSearchText(value).length > 0);

    return !isHired && hasProfessionalData;
}

/**
 * Combina el ranking de IA con los datos publicos del candidato.
 * @param {object} ranking Resultado generado por OpenAI.
 * @param {Map<number, object>} engineersById Candidatos indexados por ID.
 * @param {number} limit Cantidad maxima de resultados.
 * @returns {object[]} Candidatos ordenados para la respuesta HTTP.
 */
function buildCandidateSearchResults(ranking, engineersById, limit) {
    const usedCandidateIds = new Set();

    return (ranking.matches ?? [])
        .filter((match) => engineersById.has(match.candidateId))
        .sort((firstMatch, secondMatch) => secondMatch.score - firstMatch.score)
        .filter((match) => {
            if (usedCandidateIds.has(match.candidateId)) {
                return false;
            }

            usedCandidateIds.add(match.candidateId);
            return true;
        })
        .slice(0, limit)
        .map((match) => {
            const engineer = engineersById.get(match.candidateId);

            return {
                id: engineer.id,
                name: engineer.name,
                position: engineer.position,
                seniority: engineer.seniority,
                location: engineer.location,
                englishLevel: engineer.english_level,
                availability: engineer.availability,
                hourlyRate: engineer.hourly_rate ?? engineer.expected_rate ?? null,
                photo: engineer.photo,
                cvUrl: engineer.cv_tq ?? engineer.CV ?? null,
                score: match.score,
                reasons: match.reasons,
                matchedSkills: match.matchedSkills,
                missingSkills: match.missingSkills
            };
        });
}

class CustomerController {
    constructor() { }

    /**
     * Busca y ordena candidatos de acuerdo con la descripcion de un proyecto.
     * @param {import('express').Request} req Peticion HTTP.
     * @param {import('express').Response} res Respuesta HTTP.
     * @returns {Promise<import('express').Response>} Resultados ordenados o error.
     */
    async searchCandidates(req, res) {
        try {
            const query = normalizeSearchText(req.body?.query, 1000);
            const requestedLimit = Number(req.body?.limit ?? 5);
            const limit = Number.isInteger(requestedLimit)
                ? Math.min(Math.max(requestedLimit, 1), 10)
                : 5;

            if (query.length < 10) {
                return res.status(400).json({
                    success: false,
                    message: 'Describe el proyecto y el perfil que necesitas con al menos 10 caracteres.'
                });
            }

            const { data: engineers, error: engineersError } = await supabase
                .from('Engineers')
                .select('id,name,position,location,hourly_rate,expected_rate,status,english_level,availability,experience,job_experience,seniority,presentation_text,photo,CV,cv_tq')
                .limit(100);

            if (engineersError) {
                throw engineersError;
            }

            if (!engineers?.length) {
                return res.json({
                    success: true,
                    querySummary: query,
                    total: 0,
                    candidates: []
                });
            }

            const eligibleEngineers = engineers.filter(isSearchableEngineer);

            if (!eligibleEngineers.length) {
                return res.json({
                    success: true,
                    querySummary: query,
                    total: 0,
                    candidates: []
                });
            }

            const searchableCandidates = eligibleEngineers.map(mapEngineerForSearch);
            const ranking = await OpenAIService.rankCandidates(query, searchableCandidates, limit);
            const engineersById = new Map(eligibleEngineers.map((engineer) => [engineer.id, engineer]));
            const candidates = buildCandidateSearchResults(ranking, engineersById, limit);

            return res.json({
                success: true,
                querySummary: ranking.querySummary,
                total: candidates.length,
                candidates
            });
        } catch (error) {
            console.error('Error searching candidates:', error);

            return res.status(500).json({
                success: false,
                message: 'No fue posible buscar candidatos en este momento.'
            });
        }
    }

    /**
     * Obtiene el CV almacenado, extrae sus datos y genera un PDF con formato TalentQuote.
     * @param {import('express').Request} req Petición HTTP.
     * @param {import('express').Response} res Respuesta HTTP.
     * @returns {Promise<import('express').Response>} PDF o respuesta de error.
     */
    async cvCandidate(req, res) {
        try {
            const { idCandidate } = req.body;

            if (!idCandidate) {
                return res.status(400).json({
                    success: false,
                    message: 'El campo idCandidate es requerido.'
                });
            }

            const { data: engineer, error: engineerError } = await supabase
                .from('Engineers')
                .select('*')
                .eq('id', idCandidate)
                .single();

            if (engineerError || !engineer) {
                return res.status(404).json({
                    success: false,
                    message: 'No se encontró el candidato solicitado.'
                });
            }

            if (engineer.cv_tq) {
                return res.json({
                    success: true,
                    url: engineer.cv_tq,
                    generated: false
                });
            }

            if (!engineer.CV) {
                return res.status(422).json({
                    success: false,
                    message: 'El candidato no tiene un CV cargado.'
                });
            }

            const extractedCv = await OpenAIService.extractCvData(engineer.CV);
            const candidate = mapCandidateCv(engineer, extractedCv);
            candidate.photoDataUri = await getImageDataUri(candidate.photo);
            const documentDefinition = cvDefinition(candidate);
            const pdf = await pdfmake.createPdf(documentDefinition).getBuffer();
            const { bucket, filePath } = parseSupabaseStorageUrl(engineer.CV);
            const talentQuoteCvPath = buildTalentQuoteCvPath(filePath);
            const talentQuoteCvUrl = await StorageService.uploadPdf(
                pdf,
                bucket,
                talentQuoteCvPath
            );

            const { error: updateError } = await supabase
                .from('Engineers')
                .update({ cv_tq: talentQuoteCvUrl })
                .eq('id', idCandidate);

            if (updateError) {
                throw updateError;
            }

            return res.json({
                success: true,
                url: talentQuoteCvUrl,
                generated: true
            });
        } catch (error) {
            console.error('Error generating candidate CV:', error);

            return res.status(500).json({
                success: false,
                message: 'No fue posible generar el CV en PDF.'
            });
        }
    }
}

export default new CustomerController();
