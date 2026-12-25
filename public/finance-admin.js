// The owner-only cabinet. All calculations, validation and CSV escaping
// happen on the server; this module renders those exact figures.
export function renderFinance(f,ui){
  const {e,button,line,input,select,submit,money,when}=ui;
  if(!f)return '<div class="adm-card"><p>Не удалось загрузить финансовый отчёт. Обновите кабинет.</p></div>';
  const fmt=v=>v==null?'Не рассчитано':money(v);
  const stat=(title,value,small)=>`<article class="adm-card adm-stat"><small>${e(title)}</small><strong>${e(value)}</strong>${small?`<p>${e(small)}</p>`:''}</article>`;
  const expenseForm=(v={})=>`<form data-form="finance-expense" data-id="${e(v.id||'')}">
      ${input('Дата расхода','day',v.day||new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Minsk'}).format(new Date()),'type="date" required')}
      ${select('Категория','category',f.expenseCategories||{},v.category||'other')}
      ${input('Сумма, BYN','amount',v.amount,'inputmode="decimal" maxlength="14" placeholder="0,00" required')}
      ${input('Описание (необязательно)','label',v.label,'maxlength="120"')}
      ${submit(v.id?'Сохранить расход':'Добавить расход')}${v.id?button('finance-remove','Удалить расход','trash-2',v.id,'adm-warn'):''}
    </form>`;
  const labels={'products.save':'Товар сохранён','products.delete':'Товар удалён','promos.save':'Промокод изменён','promos.delete':'Промокод удалён',
    'settings.save':'Настройки изменены','orders.delete':'Заказ удалён','china.delete':'Заявка удалена','order.status':'Статус заказа изменён',
    'china.confirm':'Расчёт подтверждён','review.delete':'Отзыв удалён','review.moderate':'Отзыв проверен','expense.create':'Расход добавлен',
    'expense.update':'Расход изменён','expense.delete':'Расход удалён','order.cost':'Себестоимость заказа изменена','archive.cost':'Себестоимость архива изменена',
    'rewards.account':'Счёт бонусов изменён','rewards.settings':'Правила призов изменены','giveaway.save':'Розыгрыш сохранён','giveaway.delete':'Розыгрыш удалён'};
  return `<div class="adm-finance">
    <div class="adm-toolbar"><h2>Финансы <small>Все даты · BYN</small></h2>${button('finance-export','Excel (.csv)','package','','adm-primary')}</div>
    <p>Выручка учитывает только оплаченные завершённые заказы. Бесплатная завершённая покупка даёт ноль выручки, но не ноль себестоимости.</p>
    <div class="adm-stat-grid">
      ${stat('Выручка',money(f.revenue),'Завершённых заказов: '+f.completedCount)}
      ${stat('Расчётная чистая прибыль',fmt(f.netProfit),f.unknownCount?'Заказов без себестоимости: '+f.unknownCount:'Выручка минус себестоимость и внесённые расходы')}
      ${stat('Валовая прибыль',fmt(f.grossProfit),f.margin==null?'Маржа не рассчитана':'Маржинальность '+f.margin+'%')}
      ${stat('Не оплачено',money(f.unpaidTotal),'Заказов: '+f.unpaidCount)}
    </div>
    <section class="adm-card"><h3>Себестоимость и расходы</h3>
      ${line('Подтверждённая стоимость товаров и заказов',money(f.knownCogs))}
      ${line('Выручка по заказам с известной стоимостью',money(f.knownRevenue))}
      ${line('Валовая прибыль только по учтённым заказам',money(f.knownGross))}
      ${line('Неизвестная себестоимость','Заказов: '+f.unknownCount+' · '+money(f.unknownRevenue)+' выручки')}
      ${line('Дополнительные зарегистрированные расходы',money(f.operatingExpenses))}
      <p>Расходы на конкретный заказ внесите прямо в его карточку. Не дублируйте их в журнале дополнительных расходов. Себестоимость задаётся при создании товара и фиксируется при покупке.</p>
      ${f.unknownIds.length?`<details><summary>Заказы без стоимости (${f.unknownIds.length})</summary><div class="adm-actions adm-fin-order-links">${f.unknownIds.slice(0,30).map(id=>button('finance-order','#'+id,'package',id)).join('')}</div>${f.unknownIds.length>30?'<p>Остальные номера есть в выгрузке Excel.</p>':''}</details>`:''}
      ${f.archivedUnknownIds.length?`<details><summary>Удалённые заказы без стоимости (${f.archivedUnknownIds.length})</summary>${f.archivedUnknownIds.slice(0,30).map(id=>`<form data-form="finance-cost" data-id="${e(id)}">${input('Заказ #'+id+' · фактические расходы, BYN','actualCost','','inputmode="decimal" maxlength="14" required')}${submit('Сохранить')}</form>`).join('')}</details>`:''}
      ${f.archivedCount?`<p>Удалённые финансовые записи включены: ${e(f.archivedCount)}. Персональные данные в финансовом архиве не сохраняются.</p>`:''}
    </section>
    <section class="adm-card"><h3>Оплата и исполнение</h3>
      ${line('Оплачено, но не завершено',f.paidPendingCount+' · '+money(f.paidPendingTotal))}
      ${line('Отменено с отметкой об оплате (проверьте возврат)',f.paidCancelledCount+' · '+money(f.paidCancelledTotal))}
      ${button('finance-unpaid','Неоплаченные заказы','package','','adm-primary')}
      <p>Такие заказы не входят в выручку. Возвраты проверяются вручную.</p>
    </section>
    <section class="adm-card"><h3>Призы, бонусы и скидки</h3>
      ${line('Использованные бонусы',money(f.rewards.bonus))}
      ${line('Номинал использованных подарков',money(f.rewards.gift))}
      ${line('Использованные скидки колёс',money(f.rewards.wheelDiscount))}
      ${line('Итого использованные награды',money(f.rewards.redeemedTotal))}
      ${line('Другие применённые скидки',money(f.rewards.otherDiscount))}
      ${line('Реферальные начисления по сохранённым заказам',money(f.rewards.referralAccrued))}
      ${line('Текущий неиспользованный баланс бонусов',money(f.rewards.walletBalance))}
      <p>Цена наград здесь — фактически применённая скидка, не предполагаемая стоимость. Она уже уменьшила оплаченную выручку и не вычитается второй раз. Отдельные призы вне заказа заносите в расходы. Накопленные бонусы — обязательства, не повторный расход.</p>
    </section>
    <section class="adm-card"><h3>Дополнительные расходы</h3><p>За все даты · ${e(money(f.operatingExpenses))}</p>
      ${expenseForm()}
      ${f.expenses.slice(0,100).map(v=>`<details class="adm-fin-expense"><summary>${e(v.day)} · ${e(f.expenseCategories[v.category])} · ${e(money(v.amount))}${v.label?' · '+e(v.label):''}</summary>${expenseForm(v)}</details>`).join('')}
      ${f.expenses.length>100?'<p>Показаны 100 последних расходов. Все расходы есть в Excel.</p>':''}
    </section>
    <section class="adm-card"><h3>Журнал владельца</h3><p>Последние ${e(f.audit.length)} действий. Реквизиты, содержимое сообщений и другие секретные данные здесь не сохраняются.</p>
      <div class="adm-fin-audit">${f.audit.map(a=>`<div class="adm-fin-event"><strong>${e(labels[a.action]||a.action)}</strong><small>${e(when(a.at))}${a.entity?' · '+e(a.entity):''} · ID ${e(a.actor)}</small></div>`).join('')||'<p>Новые действия появятся после изменений.</p>'}</div>
    </section>
  </div>`;
}
