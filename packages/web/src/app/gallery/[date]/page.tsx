import { STORE_NAME } from '@/lib/store';
import GalleryDateClient from './gallery-date-client';

export default async function GalleryDatePage({ params }: { params: Promise<{ date: string }> }) {
  const { date } = await params;
  return <GalleryDateClient key={date} date={date} enableStorePickups={STORE_NAME === 'manman-akihabara'} />;
}
