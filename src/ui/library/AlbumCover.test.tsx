import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { AlbumCover } from './AlbumCover'
import { CoversContext } from './cover-context'
import { fixtureId } from '../../domain/catalog/catalog.fixture'

test('cambiar la portada libera el préstamo anterior e ignora su respuesta tardía', async () => {
  const first = `https://coverartarchive.org/release-group/${fixtureId(1)}/front-500`
  const second = `https://coverartarchive.org/release-group/${fixtureId(2)}/front-500`
  let resolve!: (source: string) => void
  const releaseOld = vi.fn()
  const releaseCurrent = vi.fn()
  const acquire = vi
    .fn()
    .mockReturnValueOnce({
      source: new Promise<string>((done) => {
        resolve = done
      }),
      release: releaseOld,
    })
    .mockReturnValueOnce({
      source: Promise.resolve('blob:current'),
      release: releaseCurrent,
    })
  const view = (url: string) => (
    <CoversContext
      value={{
        acquire,
        revision: 0,
        busy: false,
        activity: null,
        complete: vi.fn(),
      }}
    >
      <AlbumCover title="Portada de prueba" url={url} />
    </CoversContext>
  )
  const { rerender, unmount } = render(view(first))
  rerender(view(second))
  expect(await screen.findByRole('img')).toHaveAttribute('src', 'blob:current')
  await act(async () => {
    resolve('blob:old')
    await Promise.resolve()
  })
  expect(screen.getByRole('img')).toHaveAttribute('src', 'blob:current')
  expect(releaseOld).toHaveBeenCalledTimes(1)
  unmount()
  expect(releaseCurrent).toHaveBeenCalledTimes(1)
})

test('renovar una portada local libera la imagen anterior y muestra su nueva versión', async () => {
  const url = `https://coverartarchive.org/release-group/${fixtureId(1)}/front-500`
  const releaseOld = vi.fn()
  const releaseNew = vi.fn()
  const acquire = vi
    .fn()
    .mockReturnValueOnce({
      source: Promise.resolve('blob:old'),
      release: releaseOld,
    })
    .mockReturnValueOnce({
      source: Promise.resolve('blob:new'),
      release: releaseNew,
    })
  const view = (revision: number) => (
    <CoversContext
      value={{
        acquire,
        revision,
        busy: false,
        activity: null,
        complete: vi.fn(),
      }}
    >
      <AlbumCover title="Portada renovada" url={url} />
    </CoversContext>
  )
  const { rerender, unmount } = render(view(0))
  expect(await screen.findByRole('img')).toHaveAttribute('src', 'blob:old')
  rerender(view(1))
  expect(await screen.findByRole('img')).toHaveAttribute('src', 'blob:new')
  expect(releaseOld).toHaveBeenCalledTimes(1)
  unmount()
  expect(releaseNew).toHaveBeenCalledTimes(1)
})

test('sin portada muestra representación local sin solicitar una imagen', () => {
  render(<AlbumCover title="Eclipse ficticio" />)
  expect(screen.getByText('Sin portada registrada')).toBeVisible()
  expect(screen.queryByRole('img')).not.toBeInTheDocument()
})

test('URL guardada se carga automáticamente y tiene alternativa textual', () => {
  render(
    <AlbumCover
      title="Eclipse ficticio"
      url="https://example.invalid/portada.png"
    />,
  )
  expect(
    screen.getByRole('img', { name: 'Portada de Eclipse ficticio' }),
  ).toHaveAttribute('src', 'https://example.invalid/portada.png')
  expect(screen.getByRole('img')).toHaveAttribute(
    'referrerpolicy',
    'no-referrer',
  )
  expect(
    screen.queryByRole('button', { name: 'Mostrar portada' }),
  ).not.toBeInTheDocument()
})

test('imagen local se presenta automáticamente sin recurrir al enlace remoto', () => {
  const image = 'data:image/png;base64,iVBORw0KGgoAAAAA'
  render(
    <AlbumCover
      title="Eclipse ficticio"
      image={image}
      url="https://example.invalid/no-usar.png"
    />,
  )
  expect(screen.getByRole('img')).toHaveAttribute('src', image)
})

test('fallo de portada vuelve a placeholder y permite reintentar sin cambiar datos', () => {
  render(
    <AlbumCover
      title="Eclipse ficticio"
      url="https://example.invalid/portada.png"
    />,
  )
  const firstImage = screen.getByRole('img')
  fireEvent.error(firstImage)
  expect(screen.getByRole('status')).toHaveTextContent(
    'No pudimos cargar la portada',
  )
  expect(screen.queryByRole('img')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar portada' }))
  expect(
    screen.getByRole('img', { name: 'Portada de Eclipse ficticio' }),
  ).toBeVisible()
  expect(screen.getByRole('img')).not.toBe(firstImage)
})

test('un cambio de fuente se muestra automáticamente aunque haya fallado la portada anterior', () => {
  const { rerender } = render(
    <AlbumCover
      title="Eclipse ficticio"
      url="https://example.invalid/primera.png"
    />,
  )
  const previous = screen.getByRole('img')
  fireEvent.error(previous)
  rerender(
    <AlbumCover
      title="Eclipse corregido"
      url="https://example.invalid/segunda.jpg"
    />,
  )
  expect(screen.getByRole('img')).toHaveAttribute(
    'src',
    'https://example.invalid/segunda.jpg',
  )
  expect(screen.getByRole('img')).toHaveAccessibleName(
    'Portada de Eclipse corregido',
  )
  fireEvent.error(previous)
  expect(screen.getByRole('img')).toBeVisible()
  expect(screen.queryByRole('status')).not.toBeInTheDocument()
})

test('modo compacto conserva la imagen o el arte local sin añadir controles a las tarjetas', () => {
  const { rerender } = render(<AlbumCover title="Eclipse ficticio" compact />)
  expect(screen.queryByText('Sin portada registrada')).not.toBeInTheDocument()
  rerender(
    <AlbumCover
      title="Eclipse ficticio"
      url="https://example.invalid/portada.png"
      compact
    />,
  )
  fireEvent.error(screen.getByRole('img'))
  expect(screen.queryByRole('img')).not.toBeInTheDocument()
  expect(screen.queryByRole('button')).not.toBeInTheDocument()
  expect(screen.queryByRole('status')).not.toBeInTheDocument()
})
