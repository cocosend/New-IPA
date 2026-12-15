#pragma once

#include <array>
#include <atomic>
#include <cstddef>
#include <cstdint>
#include <type_traits>

namespace artss::engine {

/**
 * Lock-free Single-Producer Single-Consumer (SPSC) ring buffer.
 * Realtime-safe: zero mutexes, zero syscalls, zero dynamic allocations.
 * Uses acquire-release memory ordering with cache-line padding to avoid false sharing.
 */
template <typename T, std::size_t CapacityPow2>
class LockFreeRingBuffer {
  static_assert((CapacityPow2 & (CapacityPow2 - 1)) == 0 && CapacityPow2 >= 2,
                "CapacityPow2 must be a power of two >= 2");
  static_assert(std::is_trivially_copyable_v<T>,
                "LockFreeRingBuffer element must be trivially copyable for realtime safety");

public:
  static constexpr std::size_t kMask = CapacityPow2 - 1;

  bool push(const T& item) noexcept {
    const std::size_t head = head_.load(std::memory_order_relaxed);
    const std::size_t next = (head + 1) & kMask;
    if (next == tail_.load(std::memory_order_acquire)) {
      return false; // full
    }
    buffer_[head] = item;
    head_.store(next, std::memory_order_release);
    return true;
  }

  bool pop(T& out) noexcept {
    const std::size_t tail = tail_.load(std::memory_order_relaxed);
    if (tail == head_.load(std::memory_order_acquire)) {
      return false; // empty
    }
    out = buffer_[tail];
    tail_.store((tail + 1) & kMask, std::memory_order_release);
    return true;
  }

  std::size_t sizeApprox() const noexcept {
    const std::size_t head = head_.load(std::memory_order_acquire);
    const std::size_t tail = tail_.load(std::memory_order_acquire);
    return (head - tail) & kMask;
  }

  void clear() noexcept {
    tail_.store(head_.load(std::memory_order_acquire), std::memory_order_release);
  }

private:
  alignas(64) std::atomic<std::size_t> head_{0};
  alignas(64) std::atomic<std::size_t> tail_{0};
  alignas(64) std::array<T, CapacityPow2> buffer_{};
};

} // namespace artss::engine
