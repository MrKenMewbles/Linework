export function fmtEuro(cents: number, signed = false): string {
  const val = Math.round(cents / 100);
  const absStr = Math.abs(val).toLocaleString('ru-RU');
  if (signed) {
    return val >= 0 ? `+€${absStr}` : `-€${absStr}`;
  }
  return val < 0 ? `-€${absStr}` : `€${absStr}`;
}

export function fmtEuroExact(cents: number, signed = false): string {
  const val = cents / 100;
  const absStr = Math.abs(val).toFixed(2);
  if (signed) {
    return val >= 0 ? `+€${absStr}` : `-€${absStr}`;
  }
  return val < 0 ? `-€${absStr}` : `€${absStr}`;
}

export function fmtDist(meters: number): string {
  return meters >= 1000 ? `${(meters / 1000).toFixed(2)} км` : `${Math.round(meters)} м`;
}

export const POI_KIND_LABELS: Record<string, string> = {
  supermarket: 'Супермаркет',
  shop: 'Магазин',
  mall: 'ТЦ',
  university: 'Университет',
  school: 'Школа',
  hospital: 'Больница',
  station: 'Вокзал / Метро',
  office: 'Офисы',
  hotel: 'Отель',
  cafe: 'Кафе',
  food: 'Кафе / Еда',
  museum: 'Музей',
  park: 'Парк',
  landmark: 'Достопримечательность',
  culture: 'Культура',
  generic: 'Объект',
};
