// 餵食排程與防重複判斷。時間一律用「累計分鐘數」，不碰硬體，可在電腦上測試。
namespace Planner {
    export enum Action {
        None,
        Feed,   // 該餵了
        Skip,   // 不久前餵過，跳過這餐
        Missed  // 超過寬限時間仍無法餵
    }

    const DAY = 1440

    export class Plan {
        lastFeed: number  // 上次出料時間，-1 表示沒有紀錄
        lastMeal: number  // 最後一個已處理的排程時刻
        slot: number      // 目前待處理的排程時刻
        meals: number[]
        grace: number
        minGap: number

        constructor(meals: number[], grace: number, minGap: number) {
            this.meals = meals
            this.grace = grace
            this.minGap = minGap
            this.lastFeed = -1
            this.lastMeal = -1
            this.slot = -1
        }

        // 第一次使用或重設時鐘：不補餵已經過去的餐
        restart(now: number) {
            this.lastFeed = -1
            this.lastMeal = now
        }

        // 時鐘日期改變時，紀錄跟著平移
        shift(by: number) {
            if (this.lastFeed >= 0) this.lastFeed += by
            this.lastMeal += by
            if (this.slot >= 0) this.slot += by
        }

        recentlyFed(now: number): boolean {
            return this.lastFeed >= 0 && now >= this.lastFeed && now - this.lastFeed < this.minGap
        }

        poll(now: number): Action {
            const today = now - now % DAY
            this.slot = -1
            for (let day = today - DAY; day <= today; day += DAY) {
                for (let i = 0; i < this.meals.length; i++) {
                    const at = day + this.meals[i]
                    if (at <= now && at > this.lastMeal && at > this.slot) this.slot = at
                }
            }
            if (this.slot < 0) return Action.None
            if (now - this.slot >= this.grace) {
                this.lastMeal = this.slot
                return Action.Missed
            }
            if (this.recentlyFed(now)) {
                this.lastMeal = this.slot
                return Action.Skip
            }
            return Action.Feed
        }

        // 出過料就算餵過，即使中途停止，避免重複投餵
        fed(now: number) {
            this.lastFeed = now
            if (this.slot >= 0) this.lastMeal = this.slot
        }

        // 下一餐是當天的第幾分鐘
        next(now: number): number {
            const minute = now % DAY
            let first = this.meals[0]
            let later = -1
            for (let i = 0; i < this.meals.length; i++) {
                const m = this.meals[i]
                if (m < first) first = m
                if (m > minute && (later < 0 || m < later)) later = m
            }
            return later >= 0 ? later : first
        }
    }
}
