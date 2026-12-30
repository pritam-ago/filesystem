import express, { RequestHandler } from 'express';
import multer from 'multer';
import { authenticateToken } from '../middlewares/auth.middleware.js';
import { rejectDotSegments, requireOwnKey } from '../utils/ownership.js';
import {
  uploadFiles,
  createFolder,
  listFiles,
  deleteFileOrFolder,
  getSignedUrl,
  renameFileOrFolder,
  downloadFolderAsZip,
  downloadFile,
  initiateUpload,
  uploadChunk,
  completeUpload
} from '../controllers/file.controller.js';
import {
  UploadFilesRequest,
  CreateFolderRequest,
  ListFilesRequest,
  DeleteRequest,
  SignedUrlRequest,
  RenameRequest,
  DownloadFolderRequest
} from '../types.js';

const router = express.Router();
const upload = multer({ dest: 'uploads/' });
const chunkUpload = multer({ storage: multer.memoryStorage() });

router.post('/upload', authenticateToken, upload.array('files'), rejectDotSegments, uploadFiles as unknown as RequestHandler);
router.post('/folder', authenticateToken, rejectDotSegments, createFolder as unknown as RequestHandler);
router.get('/list', authenticateToken, rejectDotSegments, listFiles as unknown as RequestHandler);
router.post('/delete', authenticateToken, requireOwnKey, deleteFileOrFolder as unknown as RequestHandler);
router.get('/signed-url', authenticateToken, requireOwnKey, getSignedUrl as unknown as RequestHandler);
router.post('/rename', authenticateToken, requireOwnKey, renameFileOrFolder as unknown as RequestHandler);
router.get('/download/*', authenticateToken, rejectDotSegments, downloadFolderAsZip as unknown as RequestHandler);
router.get('/download-file', authenticateToken, requireOwnKey, downloadFile as unknown as RequestHandler);

// Chunked upload routes
router.post('/upload/initiate', authenticateToken, rejectDotSegments, initiateUpload as unknown as RequestHandler);
router.post('/upload/chunk', authenticateToken, chunkUpload.single('chunk'), requireOwnKey, uploadChunk as unknown as RequestHandler);
router.post('/upload/complete', authenticateToken, requireOwnKey, completeUpload as unknown as RequestHandler);

export default router; 