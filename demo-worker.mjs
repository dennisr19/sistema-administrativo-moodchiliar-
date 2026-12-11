export default {
  fetch() {
    return new Response('La demostración de Moodchiliar Travels fue retirada.',{
      status:410,headers:{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'}
    })
  }
}
