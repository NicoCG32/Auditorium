import { lazy } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { ScreenContent } from './ScreenContent'

afterEach(() => vi.restoreAllMocks())

test('indica una carga real y restaura la pantalla sólo después de estar disponible', async () => {
  let resolve!: () => void
  const ready = vi.fn()
  const gate = new Promise<void>((done) => {
    resolve = done
  })
  const Delayed = lazy(async () => {
    await gate
    return {
      default: () => (
        <label>
          Dato de prueba
          <input />
        </label>
      ),
    }
  })
  render(
    <ScreenContent onReady={ready} onRetry={vi.fn()}>
      <Delayed />
    </ScreenContent>,
  )
  expect(screen.getByRole('status')).toHaveTextContent('Abriendo esta sección')
  expect(ready).not.toHaveBeenCalled()
  await act(async () => {
    resolve()
    await gate
  })
  expect(
    await screen.findByRole('textbox', { name: 'Dato de prueba' }),
  ).toBeVisible()
  expect(ready).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('status')).not.toBeInTheDocument()
})

test('un fallo deja una salida clara y cambiar de pantalla permite continuar', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const retry = vi.fn()
  function Failed(): never {
    throw new Error('Chunk unavailable')
  }
  const { rerender } = render(
    <ScreenContent key="failed" onReady={vi.fn()} onRetry={retry}>
      <Failed />
    </ScreenContent>,
  )
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'volver a intentarlo',
  )
  fireEvent.click(screen.getByRole('button', { name: 'Volver a intentar' }))
  expect(retry).toHaveBeenCalledTimes(1)
  rerender(
    <ScreenContent key="another" onReady={vi.fn()} onRetry={retry}>
      <h2>Otra pantalla</h2>
    </ScreenContent>,
  )
  expect(screen.getByRole('heading', { name: 'Otra pantalla' })).toBeVisible()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('cambiar de apartado de una pantalla conserva el formulario y restaura su contexto', () => {
  const ready = vi.fn()
  const view = (location: string) => (
    <ScreenContent location={location} onReady={ready} onRetry={vi.fn()}>
      <label>
        Detalle opcional
        <input defaultValue="" />
      </label>
    </ScreenContent>
  )
  const { rerender } = render(view('/album/one'))
  const input = screen.getByRole('textbox', { name: 'Detalle opcional' })
  fireEvent.change(input, { target: { value: 'Borrador que conservo' } })
  rerender(view('/album/one/experiencia'))
  expect(screen.getByRole('textbox', { name: 'Detalle opcional' })).toBe(input)
  expect(input).toHaveValue('Borrador que conservo')
  expect(ready).toHaveBeenCalledTimes(2)
})
