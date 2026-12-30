import type { Metadata } from "next"
import { FileManager } from "@/components/file-manager/file-manager"

export const metadata: Metadata = {
  title: "Folder Gumbo",
  description: "Manage your files and folders",
}

export default async function FilesPage({
  params,
}: {
  params: Promise<{ path?: string[] }>
}) {
  const { path: segments = [] } = await params
  const path = segments.map(decodeURIComponent).join("/")

  return <FileManager initialPath={path} />
}
