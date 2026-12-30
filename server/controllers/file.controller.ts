import path from 'path';
import { Worker } from 'worker_threads';
import { fileURLToPath } from 'url';
import type { Request, Response } from 'express';
import {
  createEmptyFolder,
  listObjects,
  deleteObject,
  generateSignedUrl,
  deleteFolder,
  listAllKeys,
  getFileStream,
  copyObject,
  createMultipartUpload,
  uploadPart,
  completeMultipartUpload
} from '../utils/s3Helpers.js';
import archiver from 'archiver';
import {
  UploadFilesRequest,
  CreateFolderRequest,
  ListFilesRequest,
  DeleteRequest,
  SignedUrlRequest,
  RenameRequest,
  DownloadFolderRequest,
  InitiateUploadRequest,
  UploadChunkRequest,
  CompleteUploadRequest
} from '../types.js';
import { hasDotSegment } from '../utils/ownership.js';
import { ensureThumbnail, deleteThumbnails, moveThumbnails } from '../utils/thumbnails.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// HTTP header values may only contain Latin-1 characters, but object names can
// hold any Unicode - macOS screen recordings, for instance, put a narrow
// no-break space (U+202F) before AM/PM. Passing one straight to res.setHeader()
// throws ERR_INVALID_CHAR and the download fails with a 500.
//
// RFC 6266: send an ASCII-safe `filename` for old clients plus an RFC 5987
// `filename*` carrying the real UTF-8 name for everything current.
const contentDisposition = (filename: string): string => {
  const ascii = filename.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
  const utf8 = encodeURIComponent(filename).replace(
    /['()*]/g,
    (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${utf8}`;
};

export const uploadFiles = async (req: UploadFilesRequest, res: Response): Promise<void> => {
  const userId = req.user.userId;
  const files = req.files;
  let folderPath = req.body.folder || '';
  if (folderPath.startsWith(`users/${userId}/`)) {
    folderPath = folderPath.slice(`users/${userId}/`.length);
  }

  if (!files?.length) {
    res.status(400).json({ message: 'No files uploaded' });
    return;
  }

  const results: any[] = [];
  let completed = 0;

  files.forEach((file) => {
    const worker = new Worker(path.join(__dirname, '../workers/uploadWorker.js'), {
      workerData: { file, userId, folderPath }
    });

    worker.on('message', (data) => {
      results.push(data);
      completed++;
      if (completed === files.length) {
        res.status(200).json({ message: 'Files uploaded', results });
      }
    });

    worker.on('error', (err) => res.status(500).json({ error: err.message }));
  });
};

export const createFolder = async (req: CreateFolderRequest, res: Response): Promise<void> => {
  const userId = req.user.userId;
  const { folderPath, currentFolder } = req.body;

  if (!folderPath) {
    res.status(400).json({ message: 'Folder path required' });
    return;
  }
  
  try {
    // The browser sends the name as typed. Decoding it here broke "100% done".
    const folderPathFinal = currentFolder ? `${currentFolder}/${folderPath}` : folderPath;
    const key = `users/${userId}/${folderPathFinal.replace(/\/?$/, '/')}`;
    await createEmptyFolder(key);
    res.status(201).json({ message: 'Folder created', key });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unknown error occurred' });
  }
};

export const listFiles = async (req: ListFilesRequest, res: Response): Promise<void> => {
  const userId = req.user.userId;
  let { prefix } = req.query;

  if (prefix && !prefix.endsWith('/')) {
    prefix += '/';
  }
  
  const Prefix = `users/${userId}/${prefix || ''}`;
  console.log('Listing files with prefix:', Prefix);

  try {
    const { folders, files } = await listObjects(Prefix);
    console.log('S3 Response - Folders:', folders);
    console.log('S3 Response - Files:', files);
    res.status(200).json({ folders, files });
  } catch (err) {
    console.error("S3 List Error:", err);
    res.status(500).json({ error: "Failed to list files and folders" });
  }
};

export const deleteFileOrFolder = async (req: DeleteRequest, res: Response): Promise<void> => {
  const userId = req.user.userId;
  const { key, isFolder } = req.body;

  console.log('Delete request received:', { userId, key, isFolder });

  if (!key) {
    res.status(400).json({ message: 'Key is required' });
    return;
  }

  // A folder is a prefix. Without the slash, deleting 'trip' would also match
  // everything in 'trip-photos'.
  const fullKey = isFolder && !key.endsWith('/') ? `${key}/` : key;
  console.log('Full key for deletion:', fullKey);

  try {
    if (isFolder) {
      console.log('Deleting folder:', fullKey);
      await deleteFolder(fullKey);
      await deleteThumbnails(fullKey);
      console.log('Folder deleted successfully:', fullKey);
      res.status(200).json({ message: 'Folder deleted' });
    } else {
      console.log('Deleting file:', fullKey);
      await deleteObject(fullKey);
      await deleteThumbnails(fullKey);
      console.log('File deleted successfully:', fullKey);
      res.status(200).json({ message: 'File deleted' });
    }
  } catch (err) {
    console.error('Delete operation failed:', err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unknown error occurred' });
  }
};

export const getSignedUrl = async (req: SignedUrlRequest, res: Response): Promise<void> => {
  const userId = req.user.userId;
  const { key } = req.query;

  if (!key) {
    res.status(400).json({ message: 'Key is required' });
    return;
  }

  try {
    const url = await generateSignedUrl(key as string);
    res.json({ url });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unknown error occurred' });
  }
};

export const renameFileOrFolder = async (req: RenameRequest, res: Response): Promise<void> => {
  const userId = req.user.userId;
  const { key, newName, isFolder } = req.body;

  if (!key || !newName) {
    res.status(400).json({ message: 'Key and new name are required' });
    return;
  }
  if (typeof newName !== 'string' || newName.includes('/') || hasDotSegment(newName)) {
    res.status(400).json({ message: 'Invalid file or folder name' });
    return;
  }

  try {
    // Clean and normalize the key. Folder keys arrive with a trailing slash
    // (they come from ListObjectsV2 CommonPrefixes), which would otherwise
    // make pathParts.pop() return '' and produce a '//' source prefix that
    // matches nothing.
    const cleanKey = key.replace(/^\/+/, '').replace(/\/+$/, '');
    
    // Split the path into parts
    const pathParts = cleanKey.split('/');
    const oldName = pathParts.pop() || '';
    const parentPath = pathParts.join('/');
    
    // Construct source and destination keys
    const sourceKey = isFolder ? `${parentPath}/${oldName}/` : `${parentPath}/${oldName}`;
    const destinationKey = isFolder ? `${parentPath}/${newName}/` : `${parentPath}/${newName}`;

    // Renaming copies and then deletes, so an unchanged name would delete the
    // file, and a name already in use would silently replace what is there.
    const taken = await listAllKeys(destinationKey);
    if (isFolder ? taken.length > 0 : taken.includes(destinationKey)) {
      res.status(409).json({ message: 'Something with that name already exists here' });
      return;
    }

    if (isFolder) {
      // For folders, we need to copy all contents and then delete the old folder
      const keys = await listAllKeys(sourceKey);

      for (const oldKey of keys) {
        await copyObject(oldKey, destinationKey + oldKey.slice(sourceKey.length));
      }
      for (const oldKey of keys) {
        await deleteObject(oldKey);
      }

      // Previews live at thumbnails/<key>, so the whole subtree moves too.
      await moveThumbnails(sourceKey, destinationKey);

      // Create an empty folder marker in the new location if the folder was empty
      if (keys.length === 0) {
        await createEmptyFolder(destinationKey);
      }
    } else {
      // For files, just copy and delete
      await copyObject(sourceKey, destinationKey);
      await deleteObject(sourceKey);

      // The extension is fixed across a rename, so the existing preview is
      // still valid - move it rather than regenerate it.
      await moveThumbnails(sourceKey, destinationKey);
    }

    res.json({ message: 'Item renamed successfully' });
  } catch (err) {
    console.error('Rename error:', err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unknown error occurred' });
  }
};

export const downloadFile = async (req: Request, res: Response): Promise<void> => {
  const { key } = req.query;
  if (!key) {
    res.status(400).json({ message: 'Key is required' });
    return;
  }
  try {
    const stream = await getFileStream(key as string);
    res.setHeader('Content-Disposition', contentDisposition((key as string).split('/').pop() || 'download'));
    stream.pipe(res);
  } catch (err) {
    console.error('File download error:', err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unknown error occurred' });
  }
};

export const downloadFolderAsZip = async (req: DownloadFolderRequest, res: Response): Promise<void> => {
  const userId = req.user.userId;
  let folder = req.params[0];
  if (!folder.endsWith('/')) folder += '/';
  const fullFolderKey = `users/${userId}/${folder}`;
  try {
    const keys = await listAllKeys(fullFolderKey);
    if (keys.length === 0) {
      res.status(404).json({ message: 'No files found in folder' });
      return;
    }

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      contentDisposition(`${folder.split('/').filter(Boolean).pop() || 'folder'}.zip`)
    );

    const archive = archiver('zip', { zlib: { level: 9 } });

    archive.on('error', (err) => {
      console.error('Archive error:', err);
      res.status(500).send({ message: 'Error creating archive' });
    });

    archive.pipe(res);

    for (const key of keys) {
      if (key.endsWith('/')) continue;
      // Keep the path inside the folder, or files that share a name collide.
      archive.append(await getFileStream(key), { name: key.slice(fullFolderKey.length) });
    }

    archive.finalize();
  } catch (err) {
    console.error('Download error:', err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unknown error occurred' });
  }
};

// Initialize multipart upload
export const initiateUpload = async (req: InitiateUploadRequest, res: Response): Promise<void> => {
  const userId = req.user.userId;
  const { fileName, contentType, folder } = req.body;

  if (!fileName) {
    res.status(400).json({ message: 'File name is required' });
    return;
  }

  try {
    const key = folder ? `users/${userId}/${folder}/${fileName}` : `users/${userId}/${fileName}`;
    const uploadId = await createMultipartUpload(key, contentType);

    res.json({ uploadId, key });
  } catch (err) {
    console.error('Failed to initiate upload:', err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to initiate upload' });
  }
};

// Upload a chunk
export const uploadChunk = async (req: UploadChunkRequest, res: Response): Promise<void> => {
  const { uploadId, key, partNumber } = req.body;
  const chunk = req.file?.buffer;

  if (!uploadId || !key || !partNumber || !chunk) {
    res.status(400).json({ message: 'Missing required parameters' });
    return;
  }

  try {
    const part = await uploadPart(key, uploadId, partNumber, chunk);

    res.json({ 
      ETag: part.ETag,
      PartNumber: part.PartNumber
    });
  } catch (err) {
    console.error('Failed to upload chunk:', err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to upload chunk' });
  }
};

// Complete multipart upload
export const completeUpload = async (req: CompleteUploadRequest, res: Response): Promise<void> => {
  const { uploadId, key, parts } = req.body;

  if (!uploadId || !key || !parts) {
    res.status(400).json({ message: 'Missing required parameters' });
    return;
  }

  try {
    await completeMultipartUpload(key, uploadId, parts);

    // The chunked path is the only one the UI uses, and it never produced a
    // thumbnail - generation lived solely in the worker behind /files/upload,
    // which nothing calls. Done before responding so the listing the client
    // fetches straight afterwards already has it. ensureThumbnail never throws.
    const thumbnailKey = await ensureThumbnail(key);

    res.json({ message: 'Upload completed successfully', key, thumbnailKey });
  } catch (err) {
    console.error('Failed to complete upload:', err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to complete upload' });
  }
};
