import { makeBackup } from '../domain/backup.fixture'
import { backupSchema } from '../domain/backup'
import { fixtureId } from '../domain/catalog/catalog.fixture'

/** Synthetic collection shared by scale checks; never contains personal data. */
export function largeLibraryBackup(count = 1000) {
  const backup = makeBackup()
  const entry = backup.data.library.userAlbums[0]!
  const scoreUnits = backup.data.library.albumRatings[0]!.scoreUnits
  const genres = ['Metal', 'Rock', 'Progresivo']
  backup.data.catalog = {
    artists: Array.from({ length: Math.ceil(count / 10) }, (_, index) => ({
      id: fixtureId(10000 + index),
      catalogScope: 'personal',
      name: `Banda ficticia ${String(index + 1).padStart(4, '0')}`,
      country: 'Chile',
    })),
    albums: Array.from({ length: count }, (_, index) => ({
      id: fixtureId(20000 + index),
      catalogScope: 'personal',
      title: `Álbum de prueba ${String(index + 1).padStart(4, '0')}`,
      primaryType: 'full_length',
      categories: [],
      publicationStatus: 'unknown',
      genres,
      originalYear: 1980 + (index % 40),
    })),
    albumArtists: Array.from({ length: count }, (_, index) => ({
      albumId: fixtureId(20000 + index),
      artistId: fixtureId(10000 + Math.floor(index / 10)),
      role: 'primary',
      position: 1,
    })),
    tracks: [],
    coreTracks: [],
    releases: [],
    releaseTracks: [],
  }
  backup.data.library = {
    userAlbums: Array.from({ length: count }, (_, index) => ({
      ...entry,
      id: fixtureId(30000 + index),
      albumId: fixtureId(20000 + index),
    })),
    albumRatings: [],
    trackRatings: [],
    albumGenreRatings: Array.from({ length: count }, (_, index) =>
      genres.map((genre) => ({
        userAlbumId: fixtureId(30000 + index),
        genreKey: genre.toLocaleLowerCase('es'),
        scoreUnits,
        updatedAt: entry.updatedAt,
      })),
    ).flat(),
    ownedItems: Array.from({ length: count }, (_, index) => ({
      id: fixtureId(40000 + index),
      userAlbumId: fixtureId(30000 + index),
      medium: index % 2 ? 'purchased_digital' : 'physical',
      format: index % 2 ? 'digital_download' : 'cd',
      createdAt: entry.updatedAt,
    })),
    purchaseWishes: [],
  }
  return backupSchema.parse(backup)
}
